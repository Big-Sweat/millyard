/* Cribwork page core: the document, undo, autosave, the worker link, units, workspaces.
   The controls (app.ui) are in app-ui.js, icons in app-icons.js, charts and tables in app-chart.js. They load right after this file.

   ====================================================================================================
   WHAT OTHER WORKSPACES CAN USE        const app = TR.app
   ====================================================================================================
   Workspace
     app.workspace({ id, label, hint, icon?, keep?, mount(el, app), unmount(), show?(), hide?(), onDoc?(doc) })
         el is an empty, positioned, full-size area under the top bar. Without `keep`, leaving calls unmount() and
         throws the area away. With keep:true the area stays in the page: later visits call show(), leaving calls hide().
     app.go(id)                      switch workspace.   app.ws = id now showing
   Document (S = TR.schema; treat app.doc as read-only)
     app.doc
     app.edit(label, fn(doc), {merge:'key'}?)   one undoable change; fn changes a fresh copy; returns what fn returns.
                                     Edits in a row with the same merge key within 2 s become one undo step.
     app.undo() app.redo() app.canUndo() app.canRedo()      each returns / describes the label
     app.load(doc, {assets, name}?)  replace the project (start new). Clears undo, mesh and results.
     app.find(id) -> {obj, group:'part'|'coord'|'material'|'connection'|'named'|'meshLocal'|'analysis'|'load'|'result', analysis?}
     app.assets ; app.addAsset(key, data)        imported tessellations and meshes (sent to the worker for you)
     app.on(event, fn) -> off()      'doc' 'geom' 'mesh' 'results' 'job' 'select' 'units' 'theme' 'workspace' 'progress'
     app.emit(event, data)
   Build and solve (all return promises and reject with plain errors)
     app.geom()  -> Geom | null      latest built geometry, whole contract structure, page-side copy
     app.mesh()  -> {X, groups, stats, warnings, sig} | null     render mesh for viewer.setMesh
     app.build() app.makeMesh() app.run(analysisId) app.solveAll() app.cancel()
     app.results[analysisId] -> {id, type, ok, sets:[{label,t,freq,factor}], modes, curve, warnings, log, stats, conv, react:[{loadId:{F,M}}], sig}   (no big arrays; ask for fields)
     app.status(analysisId) -> 'none'|'solving'|'solved'|'stale'|'failed'
     app.check(obj, group, analysis) -> [problem text...]   what still needs input, [] when ready
   Worker
     app.rpc(cmd, args, onProgress) -> Promise with .cancel()      `doc: app.doc` is added to args when missing.
     app.aside(cmd, args, onProgress)    the same in a worker of its own, without the document: cancel() stops it at once and leaves results alone
         Built-in commands are listed at the top of worker.js. Two ways to run your own code there without touching worker.js:
         1. app.rpc('call', { fn:'quick.solve', args:[...] })   runs TR.quick.solve(...args, ctx)
         2. in your solver file:  (TR.jobs = TR.jobs || {})['im.run'] = async (args, ctx) => ({ out, transfer:[buffers] })
            then  app.rpc('im.run', {...}, p => ...)       ctx = {progress(p), tick(), assets, geom(doc), mesh(doc), results}
   Units and text
     app.units                       'mm' | 'm' | 'in' | 'ft' | 'inksi'      app.setUnits(id)
     app.fmt(v, quantity, {digits:4, unit:true}?) -> '12.5 mm'     SI in
     app.unit(quantity) -> 'mm'
     app.parse(text, quantity) -> SI number          accepts '10 in', '3 kN', '2*4.5 mm', '5 ft 3 in', '1/4 in'; throws plain errors
     app.say(text, level?, {action, onAction, time}?)      level 'info' (default) | 'ok' | 'bad'
     app.save(filename, data)        string | Blob | ArrayBuffer; uses the host's save dialog, else a Copy dialog
     app.command(text)               runs a line through TR.script when present
     app.theme() -> {dark, ink, ...every CSS variable without the dashes}    app.viewerTheme() -> object for viewer.setTheme
   Controls — every one returns a plain element
     ui.h(tag, attrs|null, ...children)          attrs: class, text, html (trusted only), style, on:{event:fn}, any attribute or property
     ui.icon(name) -> <svg>                      names in app-icons.js
     ui.button({label, icon, kind:'primary'|'quiet', title, onClick, disabled, menu:[items]|()=>items, pressed})
     ui.field(def, obj, onChange(key, value), ctx?)        one schema field with label, unit parsing and in-place errors
     ui.fields(defs, obj, onChange, ctx?)                  a list of them, honouring show() and group
         ctx = { owner (2nd argument of def.show), sets:[[value,label]], phys:'struct'|'heat', analysis, scope:{start(def, el), apply(def)}, point(def, cb), noScope }
         a schema-style def is all you need: ui.field({k:'v', label:'Speed', t:'num', q:'velocity'}, state, (k, v) => ...)
     ui.panel({title, body, actions:[elements], foot}) -> el; el.body, el.setTitle(t)
     ui.menu(anchorEl | {x,y}, items) -> close()           items: {label, icon, desc, key, onClick, disabled, danger, checked} | {head:'text'} | '-'
     ui.dialog({title, body, actions:[{label, kind, onClick}], wide, full, onClose}) -> {el, body, close()}      onClick returning false keeps it open
     ui.confirm(text, {ok:'Delete', danger}) -> Promise<bool> ; ui.ask(text, value, {ok}) -> Promise<string|null>
     ui.segmented({options:[[value,label,icon?]], value, onChange, label}) -> el; el.set(value)
     ui.select({options:[[value,label]], value, onChange}) ; ui.toggle({value, onChange, label})
     ui.table({cols:[{label, q, type:'num'|'text', left}], rows:[[...]], edit, add, onChange(rows), onRow(i), sel, height}) -> el; el.set({...})
     ui.chart({series:[{name, pts:[[x,y]], color?, dash?, dots?}], x:{label,q,log}, y:{label,q,log}, height, marks:[{x|y,label}], bars, onPick(x)}) -> el; el.set({...})
         values in SI; axes and hover readout are shown in the project's units
     ui.empty(text, buttonOpts?) ; ui.progress() -> el; el.set(0..1)
     app.ui.later(key, fn)           run fn once, on the next frame, after any pointer press has ended (safe redraws)
   ==================================================================================================== */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = (TR.app = {});
  const clone = (o) => JSON.parse(JSON.stringify(o));
  app.clone = clone;
  app.ui = {};

  /* ---------- events ---------- */
  const subs = {};
  app.on = (ev, fn) => { (subs[ev] = subs[ev] || new Set()).add(fn); return () => subs[ev].delete(fn); };
  app.emit = (ev, data) => { for (const fn of [...(subs[ev] || [])]) try { fn(data); } catch (e) { console.error(e); } };

  /* ---------- the document ---------- */
  app.doc = S.newDoc('Untitled');
  app.assets = {};
  app.results = {};
  let past = [], future = [], lastMerge = null, lastTime = 0;
  app.edit = function (label, fn, o) {
    const next = clone(app.doc), out = fn(next);
    const before = JSON.stringify(app.doc);
    if (JSON.stringify(next) === before) return out;
    const now = Date.now(), key = o && o.merge;
    if (!(key && key === lastMerge && now - lastTime < 2000 && past.length)) { past.push({ label, doc: app.doc }); if (past.length > 200) past.shift(); }
    lastMerge = key || null; lastTime = now; future = [];
    app.doc = next;
    changed(label);
    return out;
  };
  function changed(label) {
    app.units = app.doc.units;
    app.emit('doc', { label });
    const w = spaces[app.ws]; if (w && w.def.onDoc) try { w.def.onDoc(app.doc); } catch (e) { console.error(e); }
    saveSoon();
  }
  app.canUndo = () => (past.length ? past[past.length - 1].label : null);
  app.canRedo = () => (future.length ? future[future.length - 1].label : null);
  app.undo = function () { const p = past.pop(); if (!p) return null; future.push({ label: p.label, doc: app.doc }); app.doc = p.doc; lastMerge = null; changed(p.label); return p.label; };
  app.redo = function () { const p = future.pop(); if (!p) return null; past.push({ label: p.label, doc: app.doc }); app.doc = p.doc; lastMerge = null; changed(p.label); return p.label; };
  app.addAsset = function (key, data) { app.assets[key] = data; sent.delete(key); return key; };

  /* fills in fields added to the schema after a project was saved */
  app.repair = function (doc) {
    const d = Object.assign(S.newDoc(doc.name), doc);
    d.materials = (d.materials && d.materials.length ? d.materials : S.newDoc().materials).map((m) => Object.assign(S.defaults(S.material), m));
    d.parts = (d.parts || []).map((p) => Object.assign(S.defaults(S.part), { place: { t: [0, 0, 0], r: [0, 0, 0] } }, p));
    d.mesh = Object.assign(S.defaults(S.mesh), { locals: [] }, d.mesh);
    const fill = (group) => (o) => Object.assign(S[group][o.kind] ? S.defaults(S[group][o.kind]) : {}, o);
    d.connections = (d.connections || []).map(fill('connection'));
    d.mesh.locals = d.mesh.locals.map(fill('meshLocal'));
    d.analyses = (d.analyses || []).filter((a) => S.analysis[a.type]).map((a) => Object.assign({ from: null }, a, { set: Object.assign(S.defaults(S.analysis[a.type]), a.set), loads: (a.loads || []).map(fill('load')), results: (a.results || []).map(fill('result')) }));
    d.named = d.named || []; d.coords = d.coords || []; d.params = d.params || [];
    return d;
  };
  app.load = function (doc, o) {
    o = o || {};
    app.cancel();
    app.doc = app.repair(clone(doc)); if (o.name) app.doc.name = o.name;
    app.assets = o.assets || {};
    sent.clear(); past = []; future = []; lastMerge = null;
    geom = null; mesh = null; app.results = {}; failed = {};
    if (worker) app.rpc('reset', { doc: null }).catch(() => {});
    app.emit('load', app.doc);
    changed('Open');
    app.emit('geom', null); app.emit('mesh', null); app.emit('results', null);
  };
  app.find = function (id, doc) {
    const d = doc || app.doc;
    const look = (list, group) => { const obj = (list || []).find((x) => x.id === id); return obj && { obj, group, list }; };
    let r = look(d.parts, 'part') || look(d.coords, 'coord') || look(d.materials, 'material') || look(d.connections, 'connection') || look(d.named, 'named') || look(d.mesh.locals, 'meshLocal') || look(d.analyses, 'analysis');
    if (r) return r;
    for (const a of d.analyses) { r = look(a.loads, 'load') || look(a.results, 'result'); if (r) { r.analysis = a; return r; } }
    return null;
  };

  /* ---------- signatures: what a mesh or a result depends on, so stale ones can be marked ---------- */
  const strip = (o) => { const { name, color, ...rest } = o; return rest; };
  const on = (list) => (list || []).filter((x) => !x.off).map(strip);
  const hash = (s) => { let a = 0x811c9dc5, b = 5381; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = (Math.imul(b, 33) + c) | 0; } return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length.toString(36); };
  const active = (d) => d.parts.filter((p) => !p.suppressed);
  app.sig = {
    geom: (d = app.doc) => hash(JSON.stringify(active(d).map((p) => [p.id, p.kind, p.src, p.place]))),
    mesh: (d = app.doc) => {
      const locals = on(d.mesh.locals), useC = locals.some((l) => l.kind === 'contactSize');
      return hash(app.sig.geom(d) + JSON.stringify([Object.assign({}, d.mesh, { locals }), active(d).map((p) => [p.flat, p.kind === 'line' ? [p.sec, p.dims] : 0]), locals.length ? on(d.named) : 0, useC ? on(d.connections) : 0]));
    },
    analysis: (id, d = app.doc, depth) => {
      const a = d.analyses.find((x) => x.id === id); if (!a) return '';
      const mats = new Set(active(d).map((p) => p.mat));
      return hash(app.sig.mesh(d) + JSON.stringify([active(d).map(strip), d.materials.filter((m) => mats.has(m.id)).map(strip), on(d.connections), on(d.coords), on(d.named), a.type, a.set, on(a.loads)]) + (a.from && (depth || 0) < 6 ? app.sig.analysis(a.from, d, (depth || 0) + 1) : ''));
    }
  };

  /* ---------- what still needs input ---------- */
  const scopeGone = (sc) => {
    if (sc && sc.kind === 'named') return !app.doc.named.some((n) => n.id === sc.id);
    if (!sc || sc.kind === 'all') return false;
    const live = new Set(active(app.doc).map((p) => p.id));
    return !(sc.items || []).some((i) => live.has(i[0]));
  };
  app.check = function (obj, group, analysis) {
    const out = [];
    if (!obj || obj.off || obj.suppressed) return out;
    if (group === 'analysis') {
      const def = S.analysis[obj.type];
      if (def.needsFrom && !obj.from) out.push('Choose the static analysis that supplies the loads.');
      const loads = obj.loads.filter((l) => !l.off), needs = { spectrum: ['spectrumIn', 'a spectrum input'], random: ['psdIn', 'a PSD base excitation'] }[obj.type];
      if (needs && !loads.some((l) => l.kind === needs[0])) out.push('Add ' + needs[1] + '.');
      if (['static', 'topo'].includes(obj.type) && !loads.length) out.push('Add a support and a load.');
      if (def.phys === 'heat' && !loads.some((l) => ['temp', 'convection', 'radiation'].includes(l.kind)) && obj.type === 'thermal') out.push('Add a temperature, convection or radiation so the heat has somewhere to go.');
      return out;
    }
    if (group === 'part') { if (!app.doc.materials.some((m) => m.id === obj.mat)) out.push('Choose a material.'); return out; }
    if (group === 'named') { if (!obj.scope || !(obj.scope.items || []).length) out.push('Select geometry for this group.'); else if (scopeGone(obj.scope)) out.push('The geometry this pointed at is gone. Select it again.'); return out; }
    const def = group === 'load' ? S.load[obj.kind] : group === 'connection' ? S.connection[obj.kind] : group === 'meshLocal' ? S.meshLocal[obj.kind] : group === 'result' ? S.result[obj.kind] : null;
    if (!def) return out;
    for (const f of def.fields) {
      if (f.show && !f.show(obj, analysis)) continue;
      const v = obj[f.k];
      if (f.t === 'scope') {
        if (group === 'connection' && f.k === 'a' && obj.ground) continue;
        if (!v || (v.items && !v.items.length)) out.push(f.label === 'Applied to' ? 'Select where it applies.' : 'Select the ' + f.label.toLowerCase() + '.');
        else if (scopeGone(v)) out.push('The geometry this pointed at is gone. Select it again.');
      } else if (f.t === 'ref' && !v && f.of !== 'coords') out.push('Choose the ' + f.label.toLowerCase() + '.');
      else if (v && v.fn != null) try { const n = TR.compileFn(v.fn)(0.1, 0.1, 0.1, 1, 1, 300); if (Number.isNaN(n)) out.push(f.label + ': the formula gives no number.'); } catch (e) { out.push(f.label + ': ' + e.message); }
    }
    if (group === 'load' && ['disp', 'remoteDisp'].includes(obj.kind) && ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'].every((k) => obj[k] == null)) out.push('Every direction is free. Give at least one a value; 0 holds it still.');
    return out;
  };

  /* ---------- scopes in words ---------- */
  /* lower-case the first letter only, so "Leg X" keeps its X */
  app.low = (s) => (/^[A-Z][a-zà-ÿ’]/.test(s) || /^[A-Z] /.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
  const plural = (n, w) => n + ' ' + (n === 1 ? w : { vertex: 'vertices', body: 'bodies' }[w] || w + 's');
  app.scopeText = function (sc) {
    if (!sc) return 'Nothing selected';
    if (sc.kind === 'all') return 'All bodies';
    if (sc.kind === 'named') { const n = app.doc.named.find((x) => x.id === sc.id); return n ? n.name : 'Missing named selection'; }
    const n = (sc.items || []).length;
    if (sc.kind === 'body' && n === 1) { const p = app.doc.parts.find((x) => x.id === sc.items[0][0]); if (p) return p.name; }
    return plural(n, sc.kind);
  };
  app.scopeItems = function (sc) { // plain items for highlighting: [{part, kind, id}]
    if (sc && sc.kind === 'named') { const n = app.doc.named.find((x) => x.id === sc.id); sc = n && n.scope; }
    if (!sc) return [];
    if (sc.kind === 'all') return app.doc.parts.filter((p) => !p.suppressed).map((p) => ({ part: p.id, kind: 'body', id: 0 }));
    return (sc.items || []).map((i) => ({ part: i[0], kind: sc.kind, id: i[1] }));
  };

  /* ---------- units ----------
     A unit expression ("lbf/in^2", "N·mm", "W/m²·°C") is read as factors with dimensions m kg s K, then compared with what the field needs. */
  app.units = 'mm';
  const lbf = 4.4482216152605, inch = 0.0254, ft = 0.3048, lbm = 0.45359237, Btu = 1055.05585262, G = TR.g0;
  const FORCE = [1, 1, -2, 0], PRES = [-1, 1, -2, 0], EN = [2, 1, -2, 0], POW = [2, 1, -3, 0], LEN = [1, 0, 0, 0], MASS = [0, 1, 0, 0], TIME = [0, 0, 1, 0], NO = [0, 0, 0, 0], FRQ = [0, 0, -1, 0], TMP = [0, 0, 0, 1];
  const U = {
    m: [1, LEN], mm: [1e-3, LEN], cm: [1e-2, LEN], km: [1e3, LEN], um: [1e-6, LEN], 'µm': [1e-6, LEN], 'μm': [1e-6, LEN], micron: [1e-6, LEN], nm: [1e-9, LEN], in: [inch, LEN], inch: [inch, LEN], inches: [inch, LEN], '"': [inch, LEN], '”': [inch, LEN], ft: [ft, LEN], foot: [ft, LEN], feet: [ft, LEN], "'": [ft, LEN], '’': [ft, LEN], yd: [3 * ft, LEN], mil: [inch / 1e3, LEN], thou: [inch / 1e3, LEN], mi: [1609.344, LEN],
    kg: [1, MASS], gram: [1e-3, MASS], mg: [1e-6, MASS], t: [1e3, MASS], tonne: [1e3, MASS], lb: [lbm, MASS], lbm: [lbm, MASS], lbs: [lbm, MASS], oz: [lbm / 16, MASS], slug: [14.59390294, MASS], slinch: [175.1268352, MASS],
    s: [1, TIME], sec: [1, TIME], ms: [1e-3, TIME], us: [1e-6, TIME], 'µs': [1e-6, TIME], min: [60, TIME], h: [3600, TIME], hr: [3600, TIME], hour: [3600, TIME],
    N: [1, FORCE], kN: [1e3, FORCE], MN: [1e6, FORCE], mN: [1e-3, FORCE], lbf: [lbf, FORCE], kip: [1e3 * lbf, FORCE], kips: [1e3 * lbf, FORCE], klbf: [1e3 * lbf, FORCE], kgf: [G, FORCE], ozf: [lbf / 16, FORCE], tonf: [2e3 * lbf, FORCE],
    Pa: [1, PRES], kPa: [1e3, PRES], MPa: [1e6, PRES], GPa: [1e9, PRES], bar: [1e5, PRES], mbar: [100, PRES], atm: [101325, PRES], psi: [lbf / inch ** 2, PRES], ksi: [1e3 * lbf / inch ** 2, PRES], Msi: [1e6 * lbf / inch ** 2, PRES], psf: [lbf / ft ** 2, PRES], ksf: [1e3 * lbf / ft ** 2, PRES], torr: [133.322368, PRES], mmHg: [133.322368, PRES],
    J: [1, EN], mJ: [1e-3, EN], kJ: [1e3, EN], MJ: [1e6, EN], Btu: [Btu, EN], BTU: [Btu, EN], btu: [Btu, EN], cal: [4.1868, EN], kcal: [4186.8, EN], Nm: [1, EN], Nmm: [1e-3, EN], kNm: [1e3, EN],
    W: [1, POW], kW: [1e3, POW], mW: [1e-3, POW], MW: [1e6, POW], hp: [745.699872, POW],
    Hz: [1, FRQ], kHz: [1e3, FRQ], rpm: [Math.PI / 30, FRQ], RPM: [Math.PI / 30, FRQ], rps: [2 * Math.PI, FRQ], mph: [0.44704, [1, 0, -1, 0]], kph: [1 / 3.6, [1, 0, -1, 0]], knot: [0.514444, [1, 0, -1, 0]],
    K: [1, TMP], C: [1, TMP], '°C': [1, TMP], degC: [1, TMP], F: [1 / 1.8, TMP], '°F': [1 / 1.8, TMP], degF: [1 / 1.8, TMP], R: [1 / 1.8, TMP],
    rad: [1, NO], deg: [Math.PI / 180, NO], '°': [Math.PI / 180, NO], rev: [2 * Math.PI, NO], '%': [0.01, NO], cycles: [1, NO], cycle: [1, NO], strain: [1, NO], ustrain: [1e-6, NO]
  };
  const DIM = {
    length: LEN, area: [2, 0, 0, 0], volume: [3, 0, 0, 0], inertia: [4, 0, 0, 0], angle: NO, force: FORCE, moment: EN, stress: PRES, pressure: PRES, linePressure: [0, 1, -2, 0], stiffness: [0, 1, -2, 0], rotStiffness: EN, foundation: [-2, 1, -2, 0], mass: MASS, density: [-3, 1, 0, 0],
    accel: [1, 0, -2, 0], velocity: [1, 0, -1, 0], rotvel: FRQ, time: TIME, freq: FRQ, temp: TMP, dtemp: TMP, cte: [0, 0, 0, -1], conductivity: [1, 1, -3, -1], specificHeat: [2, 0, -2, -1], filmCoef: [0, 1, -3, -1], heatFlux: [0, 1, -3, 0], heatFlow: POW, heatGen: [-1, 1, -3, 0], energy: EN, energyDensity: PRES, strain: NO, percent: NO, cycles: NO, none: NO
  };
  const SUP = { '²': '2', '³': '3', '⁴': '4', '⁻': '-', '¹': '1' };
  function readUnit(text, asForce, gAccel) {
    const s = text.replace(/[²³⁴⁻¹]/g, (c) => '^' + SUP[c]).replace(/\^-\^/g, '^-').replace(/\bg²/g, 'g^2').replace(/\s+per\s+/g, '/');
    let f = 1, div = false; const d = [0, 0, 0, 0];
    const re = /\s*(?:([/·*⋅.()\-])|([°µμ]?[A-Za-z%]+|°|["'”’])\s*(?:\^?\s*(-?\d+))?)/y;
    let p = 0, any = false;
    while (p < s.length) {
      if (/^\s*$/.test(s.slice(p))) break;
      re.lastIndex = p; const m = re.exec(s);
      if (!m) return null;
      p = re.lastIndex;
      if (m[1]) { if (m[1] === '/') div = true; else if (m[1] === ')') div = false; continue; }
      let u = U[m[2]];
      if (gAccel && m[2] === 'g') u = [G, [1, 0, -2, 0]]; else if (m[2] === 'g') u = [1e-3, MASS];
      if (asForce && /^lbs?$/.test(m[2])) u = U.lbf;
      if (!u) return null;
      const e = (m[3] ? +m[3] : 1) * (div ? -1 : 1);
      f *= u[0] ** e; for (let i = 0; i < 4; i++) d[i] += u[1][i] * e;
      any = true; // a slash stays in force: "W/m²·°C" divides by both
    }
    return any ? { f, d } : null;
  }
  const same = (a, b) => a.every((v, i) => v === b[i]);
  const arith = (t) => { const v = TR.compileFn(t.replace(/×/g, '*').replace(/−/g, '-'))(0, 0, 0, 0, 0, 0); if (!Number.isFinite(v)) throw Error(); return v; };
  app.parse = function (text, quantity) {
    if (typeof text === 'number') return TR.fromShown(text, quantity, app.units);
    let s = String(text).trim().replace(/(\d),(?=\d{3}(\D|$))/g, '$1');
    if (!s) TR.fail('Type a number.');
    if (/^[-+]?\d+,\d+$/.test(s)) s = s.replace(',', '.');
    s = s.replace(/^([-+]?)(\d+)[\s-]+(\d+\/\d+)/, '$1($2+$3)'); // 1 1/2 in
    let m = /^([-+]?[\d.]+)\s*(?:ft|'|’)\s*([\d./\s]+?)\s*(?:in|"|”)?$/.exec(s); // 5 ft 3 in
    if (m && quantity === 'length') try { const a = arith(m[1]), b = arith(m[2].trim().replace(/\s+/, '+')); return Math.sign(a || 1) * (Math.abs(a) * ft + b * inch); } catch (e) { /* fall through */ }
    /* the longest tail that reads as a unit, after something that reads as a number */
    m = /^(.*?[\d.)]|.*?\bpi)\s*([A-Za-z°µμ%"'”’].*)$/.exec(s);
    let num = s, unit = '';
    const per = /^(.*?[\d.)])\s+1\s*\/\s*([A-Za-z°µ].*)$/.exec(s); // 1.2e-5 1/K
    if (per) { num = per[1]; unit = '/' + per[2]; }
    else if (m) {
      let cut = -1;
      for (let i = 1; i < s.length; i++) if (/[A-Za-z°µμ%"'”’]/.test(s[i]) && !/[A-Za-z]/.test(s[i - 1]) && !(/[eE]/.test(s[i]) && /[\d.]/.test(s[i - 1]) && /[-+\d]/.test(s[i + 1] || ''))) { try { arith(s.slice(0, i)); cut = i; } catch (e) { /* not a number yet */ } if (cut > 0) break; }
      if (cut > 0) { num = s.slice(0, cut); unit = s.slice(cut).trim(); }
    }
    let v;
    try { v = arith(num); } catch (e) { TR.fail('“' + text + '” isn’t a number this field can use.'); }
    if (!unit) return TR.fromShown(v, quantity, app.units);
    if (quantity === 'g' || quantity === 'psdG') { if (/^g/.test(unit)) return v; const u = readUnit(unit, false, true); if (u && quantity === 'g' && same(u.d, [1, 0, -2, 0])) return (v * u.f) / G; if (u && quantity === 'psdG' && same(u.d, [2, 0, -3, 0])) return (v * u.f) / (G * G); TR.fail('This field uses ' + app.unit(quantity) + '.'); }
    if (quantity === 'temp') { if (/^(°|deg)?\s*C$/i.test(unit)) return v + 273.15; if (/^(°|deg)?\s*F$/i.test(unit)) return (v + 459.67) / 1.8; if (unit === 'K') return v; if (unit === 'R') return v / 1.8; }
    const want = DIM[quantity] || NO;
    let u = readUnit(unit, false, quantity === 'accel');
    if (!u || !same(u.d, want)) u = readUnit(unit, true, true);
    if (!u) TR.fail('“' + unit + '” isn’t a unit Cribwork knows.');
    if (!same(u.d, want)) TR.fail(want === NO ? 'This value has no unit.' : '“' + unit + '” doesn’t fit here. Use something like ' + app.unit(quantity) + '.');
    return v * u.f;
  };
  app.unit = (quantity) => TR.unit(quantity || 'none', app.units)[0];
  app.num = function (v, digits) { // a bare number, tidy
    digits = digits || 4;
    if (v == null || Number.isNaN(v)) return '–';
    if (!Number.isFinite(v)) return v > 0 ? '∞' : '−∞';
    const a = Math.abs(v);
    if (a === 0) return '0';
    let s;
    if (a >= 1e6 || a < 1e-3) { s = v.toExponential(Math.max(0, digits - 1)).replace(/\.?0+e/, 'e').replace('e+', 'e'); }
    else s = String(+v.toPrecision(Math.max(digits, a >= 1 ? Math.floor(Math.log10(a)) + 1 : 0)));
    return s.replace('-', '−').replace('e-', 'e−');
  };
  app.fmt = function (v, quantity, o) {
    o = o || {}; const q = quantity || 'none', u = TR.unit(q, app.units);
    const s = app.num(TR.toShown(v, q, app.units), o.digits || (q === 'temp' ? 5 : 4));
    return o.unit === false || !u[0] || v == null || Number.isNaN(v) ? s : s + (u[0] === '°' || u[0] === '%' ? '' : ' ') + u[0];
  };
  app.editText = (v, quantity) => { const x = +TR.toShown(v, quantity || 'none', app.units).toPrecision(10); return x && Math.abs(x) < 1e-3 ? x.toExponential() : String(x); }; // what an input shows: round-off removed, nothing lost
  app.setUnits = (id) => { app.edit('Units', (d) => { d.units = id; }); app.emit('units', id); };

  /* ---------- worker link ---------- */
  let worker = null, ready = null, jobN = 0, loads = 0;
  const jobs = new Map(), sent = new Set();
  const base = (() => { const s = document.currentScript && document.currentScript.src; return s ? s.slice(0, s.lastIndexOf('/') + 1) : new URL('js/', document.baseURI).href; })();
  class Cancelled extends Error { constructor() { super('Stopped.'); this.cancelled = true; this.plain = true; } }
  app.Cancelled = Cancelled;
  function onMessage(e) {
    const m = e.data, j = jobs.get(m.id);
    if (m.boot) { app.worker = m.boot; app.emit('worker', m.boot); return; }
    if (!j) return;
    if (m.prog) { if (j.onProgress) j.onProgress(m.prog); app.emit('progress', { cmd: j.cmd, args: j.args, ...m.prog }); return; }
    jobs.delete(m.id); learn(m.out);
    if (m.err) { const er = m.err.cancelled ? new Cancelled() : Object.assign(Error(m.err.text), { plain: m.err.plain, hint: m.err.hint, detail: m.err.detail }); j.reject(er); } else j.resolve(m.out);
  }
  /* solves and speed tests bring back how long the equations took (js/pace.js). Read and written in one go, since another window may have learned something too */
  const learn = (out) => { if (out && out.pace && TR.pace) app.pref('pace', TR.pace.merge(app.pref('pace'), out.pace)); };
  const blobWorker = () => new Worker(URL.createObjectURL(new Blob(['self.TR_BASE=' + JSON.stringify(base) + ';importScripts(' + JSON.stringify(base + 'worker.js') + ');'], { type: 'text/javascript' })));
  function start() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const viaBlob = () => { // some hosts refuse a worker by address but allow one made here
        try { hook(blobWorker(), () => reject(Error('The solver couldn’t start in this browser.'))); } catch (e) { reject(e); }
      };
      const hook = (w, onFail) => {
        let up = false;
        w.onmessage = (e) => { if (!up) { up = true; worker = w; resolve(w); } onMessage(e); };
        w.onerror = (e) => { if (!up) { w.terminate(); onFail(); } else { e.preventDefault(); console.error('worker', e.message, e.filename, e.lineno); drop(Error('The solver stopped unexpectedly. ' + (/memory/i.test(e.message || '') ? 'It ran out of memory; use a coarser mesh.' : 'Try again.'))); } };
      };
      try { hook(new Worker(base + 'worker.js'), viaBlob); } catch (e) { viaBlob(); }
    });
    ready.catch(() => { ready = null; });
    loads++;
    return ready;
  }
  /* ends the worker and everything it was holding; the next job starts a new one */
  function drop(err) {
    if (worker) worker.terminate();
    worker = null; ready = null; sent.clear();
    for (const [, j] of jobs) j.reject(err || new Cancelled());
    jobs.clear();
    const lost = Object.keys(app.results);
    app.results = {};
    if (lost.length) app.emit('results', null);
  }
  app.rpc = function (cmd, args, onProgress) {
    const id = ++jobN; let stopped = false;
    const p = (async () => {
      const w = await start();
      if (stopped) throw new Cancelled();
      const doc = args && 'doc' in args ? args.doc : app.doc;
      if (doc) for (const q of doc.parts) { const k = q.src && q.src.asset; if (k && !sent.has(k) && app.assets[k]) { sent.add(k); w.postMessage({ id: 0, cmd: 'asset', args: { key: k, data: app.assets[k] } }); } }
      return new Promise((resolve, reject) => {
        jobs.set(id, { resolve, reject, onProgress, cmd, args });
        const { transfer, ...rest } = args || {};
        w.postMessage({ id, cmd, args: { ...rest, doc } }, transfer || []);
      });
    })();
    p.cancel = () => {
      stopped = true;
      if (!jobs.has(id)) return;
      worker.postMessage({ cancel: id });
      setTimeout(() => { if (jobs.has(id)) drop(); }, 1500);
    };
    return p;
  };

  /* the same for one job in a worker of its own. cancel() ends it on the spot, and what the main worker holds (meshes, results) isn't touched */
  app.aside = function (cmd, args, onProgress) {
    let w = null, stop; const p = new Promise((resolve, reject) => {
      const over = (f, v) => { if (w) w.terminate(); w = null; stop = () => {}; f(v); }; stop = () => over(reject, new Cancelled());
      const go = (make, next) => {
        let up = false; try { w = make(); } catch (e) { return next(e); } const me = w;
        w.onmessage = ({ data: m }) => { if (me !== w) return; if (!up) { up = true; w.postMessage({ id: 1, cmd, args: args || {} }); } if (m.id !== 1) return; if (m.prog) { if (onProgress) onProgress(m.prog); return; } if (m.err) over(reject, m.err.cancelled ? new Cancelled() : Object.assign(Error(m.err.text), { plain: m.err.plain, hint: m.err.hint })); else { learn(m.out); over(resolve, m.out); } };
        w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); if (me !== w) return; w.terminate(); w = null; next(Error(up ? 'The solver stopped unexpectedly.' + (/memory/i.test(e.message || '') ? ' It ran out of memory.' : '') : 'The solver couldn’t start in this browser.'), up); };
      }; go(() => new Worker(base + 'worker.js'), (e, up) => (up ? over(reject, e) : go(blobWorker, (e2) => over(reject, e2))));
    }); p.cancel = () => stop(); return p;
  };

  /* ---------- geometry, mesh, solve ---------- */
  let geom = null, mesh = null, failed = {}, building = null, solvingId = null, current = null;
  app.geom = () => geom;
  app.mesh = () => mesh;
  app.job = null; // {kind:'geom'|'mesh'|'solve', id?, text, pct, series}
  const setJob = (j) => { app.job = j; app.emit('job', j); };
  const track = (p) => { current = p; const done = () => { if (current === p) current = null; }; p.then(done, done); return p; };
  app.build = function () {
    const sig = app.sig.geom();
    if (geom && geom.sig === sig) return Promise.resolve(geom);
    if (building && building.sig === sig) return building.p;
    const p = app.rpc('geom', {}).then((g) => { g.sig = sig; if (app.sig.geom() === sig) { geom = g; app.emit('geom', g); } if (building && building.sig === sig) building = null; return g; }, (e) => { if (building && building.sig === sig) building = null; throw e; });
    building = { sig, p };
    return p;
  };
  app.makeMesh = async function () {
    const sig = app.sig.mesh();
    if (mesh && mesh.sig === sig) return mesh;
    if (!app.doc.parts.some((p) => !p.suppressed)) TR.fail('There is nothing to mesh yet. Add a shape or open a file first.');
    await app.build();
    setJob({ kind: 'mesh', text: 'Meshing', pct: 0 });
    try {
      const m = await track(app.rpc('mesh', {}, (g) => setJob({ kind: 'mesh', text: g.text || 'Meshing', pct: g.pct || 0 })));
      m.sig = sig; mesh = m; app.emit('mesh', m);
      return m;
    } finally { setJob(null); }
  };
  app.meshStale = () => !!mesh && mesh.sig !== app.sig.mesh();
  app.run = async function (id, quiet) {
    const a = app.doc.analyses.find((x) => x.id === id);
    if (!a) TR.fail('Add an analysis first.');
    if (solvingId) TR.fail('Another solve is running. Stop it or wait for it to finish.');
    if (a.from && app.status(a.from) !== 'solved') await app.run(a.from, true);
    delete failed[id];
    await app.makeMesh();
    const sig = app.sig.analysis(id);
    solvingId = id;
    const job = { kind: 'solve', id, text: 'Setting up', pct: 0, series: {}, t0: performance.now() };
    setJob(job);
    try {
      const r = await track(app.rpc('solve', { id, pace: app.pref('pace') }, (g) => { if (g.series) for (const k in g.series) job.series[k] = g.series[k]; if (g.text) job.text = g.text; if (g.pct != null) job.pct = g.pct; setJob(job); }));
      r.sig = sig; r.mesh = mesh; r.conv = r.conv || null; r.series = job.series; r.wall = (performance.now() - job.t0) / 1000;
      app.results[id] = r;
      if (r.ok === false) failed[id] = { text: (r.warnings && r.warnings[r.warnings.length - 1]) || 'The solution didn’t converge.', sig };
      return r;
    } catch (e) {
      if (!e.cancelled) failed[id] = { text: e.message, hint: e.hint, sig };
      throw e;
    } finally { solvingId = null; setJob(null); app.emit('results', id); }
  };
  app.solveAll = async function () { for (const a of app.doc.analyses) if (!a.off && app.status(a.id) !== 'solved') await app.run(a.id); };
  app.cancel = () => { if (current && current.cancel) current.cancel(); };
  app.status = function (id) {
    if (solvingId === id) return 'solving';
    const sig = app.sig.analysis(id);
    if (failed[id] && failed[id].sig === sig) return 'failed';
    const r = app.results[id];
    return r ? (r.sig === sig ? 'solved' : 'stale') : 'none';
  };
  app.failure = (id) => failed[id] || null;
  app.clearResults = (id) => { delete app.results[id]; delete failed[id]; app.rpc('forget', { id }).catch(() => {}); app.emit('results', id); };

  /* ---------- keeping work between visits ---------- */
  const DB = 'cribwork', openDb = () => new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const kv = async (mode, fn) => { const db = await openDb(); return new Promise((res, rej) => { const t = db.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => { db.close(); res(q && q.result); }; t.onerror = () => { db.close(); rej(t.error); }; }); };
  app.kv = { get: (k) => kv('readonly', (s) => s.get(k)).catch(() => undefined), set: (k, v) => kv('readwrite', (s) => s.put(v, k)).catch(() => undefined) };
  let saveT = 0, savedAssets = null;
  function saveSoon() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try { localStorage.setItem('cribwork.doc', JSON.stringify(app.doc)); } catch (e) { /* storage off or full: the project file still works */ }
      const keys = Object.keys(app.assets).join();
      if (keys !== savedAssets) { savedAssets = keys; app.kv.set('assets', app.assets); }
    }, 600);
  }
  app.restore = async function () {
    try {
      const t = localStorage.getItem('cribwork.doc') || localStorage.getItem('trestle.doc'); if (!t) return null;
      const doc = JSON.parse(t); if (!doc || !['cribwork', 'trestle'].includes(doc.app) || !doc.parts.length) return null;
      const need = doc.parts.some((p) => p.src && p.src.asset), assets = need ? await app.kv.get('assets') : {};
      if (need && (!assets || doc.parts.some((p) => p.src && p.src.asset && !assets[p.src.asset]))) return null;
      return { doc, assets: assets || {} };
    } catch (e) { return null; }
  };
  app.pref = (k, v) => { try { if (v === undefined) { const t = localStorage.getItem('cribwork.' + k); return t == null ? null : JSON.parse(t); } localStorage.setItem('cribwork.' + k, JSON.stringify(v)); } catch (e) { /* no storage */ } return v === undefined ? null : v; };

  /* ---------- saving a file: the host's own save dialog, else a dialog with the text to copy ---------- */
  app.save = async function (filename, data) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    try {
      if (window.claude && window.claude.use) { const d = await window.claude.use('downloads'); await d.save({ filename, data: blob }); return true; }
    } catch (e) { if (/abort|cancel/i.test(e && e.message)) return false; console.warn(e); }
    let framed = true; try { framed = window.self !== window.top; } catch (e) { /* cross-origin frame */ }
    if (!framed && !window.claude) { // opened straight from a disk or a server
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); return true;
    }
    const text = typeof data === 'string' ? data : null;
    if (text == null) { app.say('This page isn’t allowed to save files here.', 'bad'); return false; }
    const h = app.ui.h, area = h('textarea', { class: 'in', readOnly: true, style: 'height:240px;font:13px/1.4 ui-monospace,monospace' }); area.value = text;
    app.ui.dialog({ title: filename, wide: true, body: [h('p', { style: 'margin-bottom:10px' }, 'Saving isn’t available here. Copy the text and paste it into a file with this name.'), area], actions: [{ label: 'Copy', kind: 'primary', onClick: () => { area.select(); (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => app.say('Copied.', 'ok'), () => { document.execCommand('copy'); app.say('Copied.', 'ok'); }); return false; } }] });
    return false;
  };

  /* ---------- workspaces ---------- */
  const spaces = {}; app.spaces = spaces; app.ws = null;
  app.workspace = function (def) { spaces[def.id] = { def, el: null, up: false }; app.emit('workspaces', def); if (app.started && app.wantWs === def.id) app.go(def.id); };
  app.go = function (id) {
    const w = spaces[id];
    if (!w) { app.wantWs = id; app.say('That workspace is still loading.'); return false; }
    if (app.ws === id) return true;
    const area = document.getElementById('spaces'), old = spaces[app.ws];
    if (old && old.up) {
      if (old.def.keep) { old.el.hidden = true; if (old.def.hide) old.def.hide(); }
      else { try { old.def.unmount && old.def.unmount(); } catch (e) { console.error(e); } old.el.remove(); old.el = null; old.up = false; }
    }
    app.ws = id; app.wantWs = null;
    try {
      if (!w.up) { w.el = app.ui.h('div', { class: 'space', id: 'ws-' + id }); area.append(w.el); w.up = true; w.def.mount(w.el, app); }
      else { w.el.hidden = false; if (w.def.show) w.def.show(); }
    } catch (e) { console.error(e); w.el.replaceChildren(app.ui.empty('This workspace couldn’t start. ' + (e.plain ? e.message : 'Reload the page to try again.'))); }
    app.emit('workspace', id);
    return true;
  };
  app.command = async function (text) {
    if (!TR.script || !TR.script.run) TR.fail('Typed commands aren’t loaded.');
    return TR.script.run(text, app);
  };

  /* ---------- theme ---------- */
  app.theme = function () {
    const c = getComputedStyle(document.documentElement), o = { dark: c.colorScheme.includes('dark') && !c.colorScheme.includes('light') };
    for (const k of 'bg view0 view1 panel panel2 field line line2 ink ink2 ink3 accent accent2 onaccent tint hover ok warn bad busy s1 s2 s3 s4 s5 s6 edge ui tight'.split(' ')) o[k] = c.getPropertyValue('--' + k).trim();
    return o;
  };
  app.viewerTheme = function () { const t = app.theme(); return { bg0: t.view0, bg1: t.view1, ink: t.ink, accent: t.accent, sel: t.accent, hover: t.accent2, edge: t.edge, font: '13px/1.35 ' + t.tight }; };
  const themed = () => app.emit('theme', app.theme());
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themed); } catch (e) { /* old browser */ }
  new MutationObserver(themed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  /* one place for errors that reach the person */
  app.error = function (e) {
    if (!e || e.cancelled) return;
    if (!e.plain) console.error(e);
    app.say(e.plain ? e.message + (e.hint ? ' ' + e.hint : '') : 'Something went wrong: ' + (e.message || e), 'bad');
  };
  app.try = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { app.error(e); } };
})();
