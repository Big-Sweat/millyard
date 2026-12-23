/* The Analyze workspace's own model: what is selected, the outline tree with its state marks, and every action on objects. TR.analyze = A */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, A = (TR.analyze = TR.analyze || {});
  const v3 = TR.v3;

  /* ---------- selection of outline items ---------- */
  A.sel = [];
  A.closed = new Set(); // folded outline rows
  A.select = function (ids, o) {
    ids = Array.isArray(ids) ? ids : ids ? [ids] : [];
    if (ids.join() === A.sel.join() && !(o && o.force)) return;
    A.sel = ids; if (A.pick) A.stopPick();
    for (const id of ids) { let n = A.node(id); while (n && n.parent) { A.closed.delete(n.parent.id); n = n.parent; } }
    app.emit('select', ids);
  };
  A.primary = () => A.node(A.sel[A.sel.length - 1]) || null;

  /* ---------- the outline ---------- */
  const GROUPS = [['g:geometry', 'Geometry', 'geometry'], ['g:coords', 'Coordinate systems', 'coords'], ['g:materials', 'Materials', 'materials'], ['g:connections', 'Connections', 'connections'], ['g:mesh', 'Mesh', 'mesh'], ['g:named', 'Named selections', 'named']];
  let tree = null, index = new Map();
  A.tree = function () {
    if (tree) return tree;
    const d = app.doc; index = new Map();
    const node = (id, label, icon, group, obj, extra) => { const n = Object.assign({ id, label, icon, group, obj, kids: [] }, extra); index.set(id, n); return n; };
    const put = (p, n) => { n.parent = p; p.kids.push(n); return n; };
    const roots = GROUPS.map(([id, label, icon]) => node(id, label, icon, 'group'));
    const [geo, cs, mat, con, mesh, named] = roots, leaf = (p, group) => (o) => put(p, node(o.id, o.name, ui.iconFor(group, o), group, o));
    d.parts.forEach(leaf(geo, 'part')); d.coords.forEach(leaf(cs, 'coord')); d.materials.forEach(leaf(mat, 'material')); d.connections.forEach(leaf(con, 'connection')); d.mesh.locals.forEach(leaf(mesh, 'meshLocal')); d.named.forEach(leaf(named, 'named'));
    for (const a of d.analyses) {
      const n = node(a.id, a.name, a.type, 'analysis', a, { analysis: a }); roots.push(n);
      put(n, node('set:' + a.id, 'Settings', 'settings', 'settings', a, { analysis: a }));
      for (const l of a.loads) put(n, node(l.id, l.name, ui.iconFor('load', l), 'load', l, { analysis: a }));
      const s = put(n, node('sol:' + a.id, 'Solution', 'solution', 'solution', a, { analysis: a }));
      for (const r of a.results) put(s, node(r.id, r.name, ui.iconFor('result', r), 'result', r, { analysis: a }));
    }
    return (tree = roots);
  };
  A.node = (id) => { A.tree(); return index.get(id); };
  app.on('doc', () => {
    tree = null; A.tree();
    const keep = A.sel.filter((id) => index.has(id)); if (keep.length !== A.sel.length) { A.sel = keep.length ? keep : ['g:geometry']; app.emit('select', A.sel); }
  });

  /* mark: none ready needs stale solved failed solving off    why: list of plain sentences */
  A.state = function (n) {
    const o = n.obj, st = (mark, ...why) => ({ mark, why: why.filter(Boolean) });
    if (o && (o.off || o.suppressed) && n.group !== 'settings' && n.group !== 'solution') return st('off', o.suppressed ? 'Left out of the model' : 'Turned off');
    if (n.group === 'group') {
      if (n.id === 'g:geometry') return app.doc.parts.length ? st('ready', app.doc.parts.length + (app.doc.parts.length === 1 ? ' part' : ' parts')) : st('needs', 'Add a shape or open a file.');
      if (n.id === 'g:mesh') { if (app.job && app.job.kind === 'mesh') return st('solving', 'Meshing'); if (A.meshError && A.meshError.sig === app.sig.mesh()) return st('failed', A.meshError.text); const bad = n.kids.some((k) => A.state(k).mark === 'needs'); if (bad) return st('needs', 'A mesh control needs input.'); return !app.mesh() ? st('none', 'Not meshed yet') : app.meshStale() ? st('stale', 'The model changed after meshing.') : st('solved', 'Meshed'); }
      const kids = n.kids.map(A.state); return kids.some((k) => k.mark === 'needs') ? st('needs', 'An item inside needs input.') : st(n.kids.length ? 'ready' : 'none');
    }
    if (n.group === 'solution' || n.group === 'result') {
      const s = app.status(n.analysis.id);
      if (n.group === 'result') { const p = app.check(o, 'result', n.analysis); if (p.length) return st('needs', ...p); if (A.resultError[o.id]) return st('failed', A.resultError[o.id]); }
      if (s === 'solving') return st('solving', 'Solving'); if (s === 'failed') return st('failed', (app.failure(n.analysis.id) || {}).text);
      return s === 'solved' ? st('solved', 'Solved') : s === 'stale' ? st('stale', 'Inputs changed after solving. Solve again to update.') : st('none', 'Not solved yet');
    }
    if (n.group === 'settings') return st('ready');
    if (n.group === 'analysis') {
      const p = A.problems(n.analysis); if (p.length) return st('needs', ...p.map((q) => q.text));
      const s = app.status(o.id); return s === 'failed' ? st('failed', (app.failure(o.id) || {}).text) : s === 'solving' ? st('solving', 'Solving') : s === 'solved' ? st('solved', 'Solved') : s === 'stale' ? st('stale', 'Inputs changed after solving.') : st('ready', 'Ready to solve');
    }
    const p = app.check(o, n.group, n.analysis);
    return p.length ? st('needs', ...p) : st('ready');
  };
  A.resultError = {};
  app.on('results', () => { A.resultError = {}; });
  /* everything that would stop an analysis from solving: [{id, text}] */
  A.problems = function (a) {
    const out = app.check(a, 'analysis', a).map((text) => ({ id: a.id, text }));
    for (const l of a.loads) for (const t of app.check(l, 'load', a)) out.push({ id: l.id, text: l.name + ': ' + t });
    for (const c of app.doc.connections) for (const t of app.check(c, 'connection')) out.push({ id: c.id, text: c.name + ': ' + t });
    for (const p of app.doc.parts) for (const t of app.check(p, 'part')) out.push({ id: p.id, text: p.name + ': ' + t });
    if (!app.doc.parts.some((p) => !p.suppressed)) out.unshift({ id: 'g:geometry', text: 'Add a shape or open a file first.' });
    return out;
  };

  /* a few words that say what an item holds */
  A.brief = function (n) {
    const o = n.obj; if (!o) return '';
    const val = (v, q) => (v == null ? '' : v.tab ? 'table' : v.fn != null ? 'formula' : app.fmt(v, q, { digits: 3 }));
    if (n.group === 'load') {
      const f = S.load[o.kind].fields, main = o.by === 'comp' ? null : f.find((x) => x.t === 'num' && x.q && x.k !== 'phase' && (!x.show || x.show(o, n.analysis)));
      if (o.by === 'comp') { const q = f.find((x) => x.k === 'x').q; return app.fmt(Math.hypot(...['x', 'y', 'z'].map((k) => (typeof o[k] === 'number' ? o[k] : 0))), q, { digits: 3 }); }
      if (['disp', 'remoteDisp'].includes(o.kind)) return ['ux', 'uy', 'uz'].filter((k) => o[k] != null).map((k) => k[1].toUpperCase()).join(' ');
      return main ? val(o[main.k], main.q) : '';
    }
    if (n.group === 'part') { const m = app.doc.materials.find((x) => x.id === o.mat); return m ? m.name.split(',')[0] : ''; }
    if (n.group === 'connection') { const t = S.connection[o.kind].fields.find((x) => x.k === 'type'); return t ? (t.opts.find((x) => x[0] === o.type) || ['', ''])[1] : ''; }
    if (n.group === 'named') return app.scopeText(o.scope).replace('Nothing selected', '');
    if (n.group === 'meshLocal' && o.kind === 'size') return o.how === 'div' ? o.div + ' div' : app.fmt(o.size, 'length', { digits: 3 });
    if (n.group === 'result' && app.status(n.analysis.id) === 'solved') { const f = A.fields.get(A.fieldKey(o, n.analysis)); return f && f.max != null ? app.fmt(S.result[o.kind].low ? f.min : f.max, f.q || A.quantity(o), { digits: 3 }) : ''; }
    return '';
  };

  /* ---------- names ---------- */
  const names = (d) => new Set([...d.parts, ...d.coords, ...d.materials, ...d.connections, ...d.named, ...d.mesh.locals, ...d.analyses].map((x) => x.name));
  A.uniq = function (base, list) { const used = list ? new Set(list.map((x) => x.name)) : names(app.doc); if (!used.has(base)) return base; const stem = base.replace(/ \d+$/, ''); let i = 2; while (used.has(stem + ' ' + i)) i++; return stem + ' ' + i; };

  /* ---------- adding ---------- */
  /* the picked geometry, if a field can take it */
  A.scopeFromPick = function (allow) {
    const items = A.stage ? A.stage.picked() : []; if (!items.length) return null;
    const kind = items[0].kind === 'body' ? 'body' : items[0].kind;
    if (kind === 'node' || !allow.split(' ').includes(kind)) return null;
    return { kind, items: items.filter((i) => i.kind === kind).map((i) => [i.part, kind === 'body' ? 0 : i.id]) };
  };
  const seeded = (o, def) => { const f = def.fields.find((x) => x.t === 'scope' && x.k === 'scope') || def.fields.find((x) => x.t === 'scope'); if (f && !o[f.k]) { const sc = A.scopeFromPick(f.allow); if (sc) o[f.k] = sc; } return o; };
  A.after = function (id, def) { // select the new object; go straight to picking when it still needs geometry
    A.select(id); const n = A.node(id), f = def && def.fields.find((x) => x.t === 'scope' && !n.obj[x.k] && !(x.k === 'a' && n.obj.ground));
    if (f && A.details) A.details.focusScope(f.k);
    return id;
  };
  A.addLoad = function (kind, aid) {
    const a = app.doc.analyses.find((x) => x.id === aid), def = S.load[kind], o = seeded(S.newLoad(kind, { name: A.uniq(def.label, a.loads) }), def);
    app.edit('Add ' + def.label.toLowerCase(), (d) => { d.analyses.find((x) => x.id === aid).loads.push(o); }); return A.after(o.id, def);
  };
  A.addResult = function (kind, aid, over) {
    const a = app.doc.analyses.find((x) => x.id === aid), def = S.result[kind], o = Object.assign(S.newResult(kind, { name: A.uniq(def.label, a.results) }), over);
    if (S.analysis[a.type].phys === 'heat' && 'field' in o && !(over && over.field)) o.field = 'T';
    if (a.type === 'harmonic' && o.set === 'last') o.set = 'max'; if (a.type === 'modal' || a.type === 'buckling') { if (o.set === 'last') o.set = 0; }
    if (!def.probe || kind === 'probe') seeded(o, { fields: def.fields.filter((f) => f.k === 'scope' && f.d !== undefined && !o.scope) });
    app.edit('Add ' + def.label.toLowerCase(), (d) => { d.analyses.find((x) => x.id === aid).results.push(o); }); return A.after(o.id, def);
  };
  const FIRST = { static: ['deform', 'vonMises'], modal: ['deform'], harmonic: ['freqResp', 'vonMises'], transient: ['deform', 'history'], explicit: ['deform', 'vonMises'], buckling: ['deform'], spectrum: ['deform', 'vonMises'], random: ['deform', 'vonMises'], thermal: ['temperature', 'heatFluxR'], thermalT: ['temperature', 'history'], topo: ['density'] };
  A.addAnalysis = function (type) {
    const def = S.analysis[type], a = S.newAnalysis(type, { name: A.uniq(def.label, app.doc.analyses) });
    if (def.needsFrom) { const s = app.doc.analyses.find((x) => def.from.includes(x.type)); if (s) a.from = s.id; }
    a.results = FIRST[type].map((k) => { const r = S.newResult(k); if (def.phys === 'heat' && 'field' in r) r.field = 'T'; if (r.set === 'last') r.set = type === 'harmonic' ? 'max' : type === 'modal' || type === 'buckling' ? 0 : 'last'; return r; });
    app.edit('Add ' + def.label.toLowerCase(), (d) => { d.analyses.push(a); }); A.select(a.id); return a.id;
  };
  A.addShape = function (shape, p) {
    const def = S.shape[shape], src = { type: 'shape', shape, p: Object.assign(S.defaults(def), p) }, o = S.newPart(def.kind, src, { name: A.uniq(def.label, app.doc.parts) });
    const g = app.geom(); if (g && g.parts.length) o.place.t = [Math.max(...g.parts.map((q) => q.bbox[3])) * 1.15 + 0.01, 0, 0]; // clear of what is there
    o.mat = app.doc.materials[0].id;
    app.edit('Add ' + def.label.toLowerCase(), (d) => { d.parts.push(o); }); A.select(o.id); return o.id;
  };
  A.addConnection = function (kind) { const def = S.connection[kind], o = seeded(S.newConnection(kind, { name: A.uniq(def.label, app.doc.connections) }), def); app.edit('Add ' + def.label.toLowerCase(), (d) => { d.connections.push(o); }); return A.after(o.id, def); };
  A.addLocal = function (kind) { const def = S.meshLocal[kind], o = seeded(S.newMeshLocal(kind, { name: A.uniq(def.label, app.doc.mesh.locals) }), def); const m = app.mesh(), hs = m && m.h ? Object.values(m.h) : []; if ('size' in o && hs.length) o.size = +(Math.min(...hs) / 2).toPrecision(2); app.edit('Add ' + def.label.toLowerCase(), (d) => { d.mesh.locals.push(o); }); return A.after(o.id, def); };
  A.addCoord = function () {
    const o = Object.assign({ id: TR.uid('c') }, S.defaults(S.coord), { name: A.uniq('Coordinate system', app.doc.coords) }), it = A.stage && A.stage.picked()[0], f = it && it.kind === 'face' && A.face(it);
    if (f && f.axis) { o.type = 'cyl'; o.o = f.axis.o.slice(); o.z = f.axis.d.slice(); o.x = v3.perp(o.z); } else if (f) { o.o = f.c.slice(); if (f.n) { o.z = f.n.slice(); o.x = v3.perp(o.z); } }
    app.edit('Add coordinate system', (d) => { d.coords.push(o); }); A.select(o.id); return o.id;
  };
  A.addNamed = function (scope, name, rule) { const o = { id: TR.uid('n'), name: name || A.uniq('Selection', app.doc.named), scope: scope || A.scopeFromPick('face edge vertex body'), rule: rule || null }; app.edit('Add named selection', (d) => { d.named.push(o); }); A.select(o.id); return o.id; };
  A.addMaterial = function (from) { const m = from ? app.clone(from) : S.defaults(S.material), used = new Set(app.doc.materials.map((x) => x.id)); m.id = m.id && !used.has(m.id) ? m.id : TR.uid('m'); m.name = A.uniq(m.name || 'New material', app.doc.materials); app.edit('Add material', (d) => { d.materials.push(m); }); A.select(m.id); return m.id; };

  /* ---------- common actions on one or several items ---------- */
  const REMOVABLE = new Set(['part', 'coord', 'material', 'connection', 'named', 'meshLocal', 'analysis', 'load', 'result']);
  A.can = (n, what) => !!n && REMOVABLE.has(n.group) && (what !== 'off' || !['coord', 'material', 'named'].includes(n.group)) && (what !== 'delete' || n.group !== 'material' || app.doc.materials.length > 1);
  A.remove = function (ids) {
    const ns = ids.map(A.node).filter((n) => A.can(n, 'delete')); if (!ns.length) return;
    const inUse = ns.filter((n) => n.group === 'material' && app.doc.parts.some((p) => p.mat === n.id)); if (inUse.length) { app.say(inUse[0].label + ' is used by a part. Give the part another material first.', 'bad'); return; }
    const next = ns[0].parent ? ns[0].parent.id : 'g:geometry', gone = new Set(ns.map((n) => n.id));
    app.edit('Delete ' + (ns.length === 1 ? ns[0].label : ns.length + ' items'), (d) => {
      const f = (l) => l.filter((x) => !gone.has(x.id));
      d.parts = f(d.parts); d.coords = f(d.coords); d.materials = f(d.materials); d.connections = f(d.connections); d.named = f(d.named); d.mesh.locals = f(d.mesh.locals); d.analyses = f(d.analyses);
      for (const a of d.analyses) { a.loads = f(a.loads); a.results = f(a.results); if (gone.has(a.from)) a.from = null; }
    });
    A.select(A.node(next) ? next : 'g:geometry');
    app.say('Deleted ' + (ns.length === 1 ? ns[0].label : ns.length + ' items') + '.', 'info', { action: 'Undo', onAction: app.undo });
  };
  A.rename = (id, name) => { name = String(name || '').trim(); if (name) app.edit('Rename', (d) => { const r = app.find(id, d); if (r) r.obj.name = name; }); };
  A.toggleOff = function (ids) { const ns = ids.map(A.node).filter((n) => A.can(n, 'off')); if (!ns.length) return; const key = (n) => (n.group === 'part' ? 'suppressed' : 'off'), on = !ns.every((n) => n.obj[key(n)]); app.edit(on ? 'Turn off' : 'Turn on', (d) => { for (const n of ns) app.find(n.id, d).obj[key(n)] = on; }); };
  A.duplicate = function (ids) {
    const made = []; const ns = ids.map(A.node).filter((n) => A.can(n)); if (!ns.length) return;
    app.edit('Duplicate', (d) => { for (const n of ns) { const r = app.find(n.id, d), c = app.clone(r.obj); c.id = TR.uid(c.id[0]); c.name = A.uniq(c.name, r.list); if (n.group === 'analysis') { const map = {}; for (const l of c.loads) { const id = TR.uid('l'); map[l.id] = id; l.id = id; } for (const q of c.results) { q.id = TR.uid('r'); if (map[q.load]) q.load = map[q.load]; } } if (n.group === 'part') { const g = app.geom(), gp = g && g.parts.find((q) => q.id === n.id); if (gp) c.place.t = v3.add(c.place.t, [0, (gp.bbox[4] - gp.bbox[1]) * 1.15 + 0.002, 0]); } r.list.splice(r.list.indexOf(r.obj) + 1, 0, c); made.push(c.id); } });
    A.select(made);
  };
  /* move loads or results to another analysis, or reorder within a list. copy keeps the original. */
  A.move = function (ids, toAnalysis, beforeId, copy) {
    const ns = ids.map(A.node).filter((n) => n && (n.group === 'load' || n.group === 'result')); if (!ns.length) return;
    const to = app.doc.analyses.find((a) => a.id === toAnalysis), bad = ns.filter((n) => !S[n.group][n.obj.kind].on.includes(to.type));
    if (bad.length) { app.say(bad[0].label + ' doesn’t apply to a ' + S.analysis[to.type].label.toLowerCase() + ' analysis.', 'bad'); return; }
    app.edit(copy ? 'Copy to ' + to.name : 'Move', (d) => { for (const n of ns) { const r = app.find(n.id, d), dst = d.analyses.find((a) => a.id === toAnalysis)[n.group === 'load' ? 'loads' : 'results']; let o = r.obj; if (copy) { o = app.clone(o); o.id = TR.uid(n.group[0]); } else r.list.splice(r.list.indexOf(o), 1); const at = beforeId ? dst.findIndex((x) => x.id === beforeId) : -1; dst.splice(at < 0 ? dst.length : at, 0, o); } });
  };
  A.set = function (id, k, v, o) { const n = A.node(id); app.edit('Change ' + (n ? n.label : k), (d) => { const r = app.find(id, d); if (r) r.obj[k] = v; }, o || { merge: id + k }); };

  /* ---------- geometry questions ---------- */
  A.gpart = (id) => { const g = app.geom(); return g && g.parts.find((p) => p.id === id); };
  A.face = (it) => { const p = A.gpart(it.part); return p && p.faces[it.id]; };
  A.entity = (it) => { const p = A.gpart(it.part); return p && (it.kind === 'face' ? p.faces[it.id] : it.kind === 'edge' ? p.edges[it.id] : it.kind === 'vertex' ? p.verts[it.id] : p); };
  A.centre = function (items) { let n = 0; const c = [0, 0, 0]; for (const it of items) { const e = A.entity(it); if (!e) continue; const w = it.kind === 'face' ? e.area || 1 : it.kind === 'edge' ? e.len || 1 : 1; let p = e.p || e.c; if (it.kind === 'edge' && !e.c && e.P) { const m = 3 * Math.floor(e.P.length / 6), q = m >= 3 && e.P.length === 6 ? null : e.P; p = q ? [q[m], q[m + 1], q[m + 2]] : [0, 1, 2].map((k) => (e.P[k] + e.P[k + 3]) / 2); } if (!p) continue; for (let k = 0; k < 3; k++) c[k] += w * p[k]; n += w; } return n ? v3.mul(c, 1 / n) : null; };
  A.direction = function (it) { const e = A.entity(it); if (!e) return null; if (it.kind === 'face') return e.n ? e.n.slice() : e.axis ? e.axis.d.slice() : null; if (it.kind === 'edge') { if (e.axis) return e.axis.slice(); const n = e.P.length; return v3.unit([e.P[n - 3] - e.P[0], e.P[n - 2] - e.P[1], e.P[n - 1] - e.P[2]]); } return null; };

  /* grow a selection by a rule. seed items -> items */
  A.RULES = [['radius', 'Same radius', 'face edge'], ['size', 'Same size', 'face edge'], ['normal', 'Facing the same way', 'face'], ['plane', 'On the same plane', 'face'], ['tangent', 'Tangent chain', 'face'], ['touching', 'Touching faces', 'face'], ['part', 'All of this kind on the part', 'face edge vertex']];
  A.grow = function (by, seeds, anyPart) {
    const g = app.geom(); if (!g || !seeds.length) return seeds;
    const kind = seeds[0].kind, out = new Map(seeds.map((s) => [s.part + ':' + s.id, s])), near = (a, b, t) => Math.abs(a - b) <= (t || 1e-3) * Math.max(Math.abs(a), Math.abs(b), 1e-12);
    const add = (part, id) => out.set(part + ':' + id, { part, kind, id });
    if (by === 'tangent' || by === 'touching') {
      const queue = seeds.slice();
      while (queue.length) { const s = queue.pop(), p = A.gpart(s.part); if (!p) continue; for (const e of p.edges) { if (e.faces.length < 2 || !e.faces.includes(s.id)) continue; const o = e.faces[0] === s.id ? e.faces[1] : e.faces[0]; if (out.has(s.part + ':' + o) || (by === 'tangent' && !smooth(p, e))) continue; add(s.part, o); if (by === 'tangent') queue.push({ part: s.part, kind, id: o }); } }
      return [...out.values()];
    }
    for (const s of seeds) { const e = A.entity(s); if (!e) continue;
      for (const p of g.parts) { if (!anyPart && p.id !== s.part) continue; for (const q of kind === 'face' ? p.faces : kind === 'edge' ? p.edges : p.verts) {
        const ok = by === 'part' ? true : by === 'radius' ? e.r && q.r && q.type === e.type && near(e.r, q.r) : by === 'size' ? near(kind === 'face' ? e.area : e.len, kind === 'face' ? q.area : q.len, 5e-3) && q.type === e.type : by === 'normal' ? e.n && q.n && v3.dot(e.n, q.n) > 0.9998 : by === 'plane' ? e.n && q.n && v3.dot(e.n, q.n) > 0.9998 && Math.abs(v3.dot(v3.sub(q.c, e.c), e.n)) < 1e-6 + 1e-4 * Math.sqrt(e.area) : false;
        if (ok) add(p.id, q.id); } } }
    return [...out.values()];
  };
  function smooth(p, e) { // do the two faces meet without a corner along this edge?
    if (!e.vi || e.vi.length < 2) return false;
    const m = Math.floor((e.vi.length - 1) / 2), a = e.vi[m], b = e.vi[m + 1], n = [];
    for (let t = 0; t < p.TF.length && n.length < 2; t++) { const i = [p.T[3 * t], p.T[3 * t + 1], p.T[3 * t + 2]]; if (!i.includes(a) || !i.includes(b)) continue; const P = i.map((k) => [p.V[3 * k], p.V[3 * k + 1], p.V[3 * k + 2]]); n.push(v3.unit(v3.cross(v3.sub(P[1], P[0]), v3.sub(P[2], P[0])))); }
    return n.length === 2 && v3.dot(n[0], n[1]) > Math.cos((13 * Math.PI) / 180);
  }
  /* named selections made by a rule follow the geometry */
  app.on('geom', (g) => {
    if (!g) return;
    for (const n of app.doc.named) if (n.rule && n.rule.seed && n.scope) { const items = A.grow(n.rule.by, n.rule.seed.map((i) => ({ part: i[0], kind: n.scope.kind, id: i[1] })), n.rule.any).map((i) => [i.part, i.id]); if (items.length && JSON.stringify(items) !== JSON.stringify(n.scope.items)) app.edit('Update ' + n.name, (d) => { d.named.find((x) => x.id === n.id).scope.items = items; }, { merge: 'rule' }); }
  });

  /* ---------- result values, fetched once per choice ---------- */
  A.fields = new Map();
  A.fieldKey = (res, a) => { const r = app.results[a.id]; const { name, off, id, ...rest } = res; return (r ? r.sig : '') + a.id + JSON.stringify(rest); };
  A.quantity = function (res) { const def = S.result[res.kind]; if (res.kind === 'fatigue') return { life: 'cycles', alt: 'stress' }[res.show] || 'none'; if (res.kind === 'contactTool') return { gap: 'length', penetration: 'length', slide: 'length', status: 'none' }[res.show] || 'pressure'; if (res.kind === 'beamForces') return { torsion: 'moment', momentY: 'moment', momentZ: 'moment', combined: 'stress' }[res.show] || 'force'; if (res.field) { if (res.kind === 'freqResp') return { u: 'length', v: 'velocity', a: 'accel', s: 'stress' }[res.field]; const f = [...S.fields.struct, ...S.fields.heat].find((x) => x[0] === res.field); if (f) return f[2]; } return def.q; };
  A.field = async function (res, a) {
    const key = A.fieldKey(res, a); let f = A.fields.get(key);
    if (!f) { f = relative(res, a, await app.rpc('field', { id: a.id, res })); if (A.fields.size > 24) A.fields.delete(A.fields.keys().next().value); A.fields.set(key, f); app.emit('field', { res, f }); }
    return f;
  };
  /* modes have no true size, so everything about them is shown as a share of the largest */
  function relative(res, a, f) {
    if (!['modal', 'buckling'].includes(a.type)) return f; const m = Math.max(Math.abs(f.max), Math.abs(f.min));
    if (!(m > 0)) return f; for (let i = 0; i < f.v.length; i++) f.v[i] /= m; f.min /= m; f.max /= m; f.q = 'none'; f.rel = true; f.notes = [S.result[res.kind].group === 'Deformation' ? 'A mode shape has no true size. 1 marks the place that moves most.' : 'A mode has no true size, so these values only compare one place with another. 1 marks the highest.']; return f;
  }
  A.sets = function (a) { // choices for "Display at"
    const r = app.results[a.id]; if (!r || !r.sets) return [];
    return r.sets.map((s, i) => [i, s.label || (s.freq != null ? app.fmt(s.freq, 'freq') : s.t != null ? app.fmt(s.t, 'time') : 'Set ' + (i + 1))]);
  };
  app.on('load', () => { A.fields.clear(); A.sel = []; A.closed.clear(); A.meshError = null; });

  /* ---------- meshing, solving, contacts: with the messages a person needs ---------- */
  A.mesh = async function () { try { const m = await app.makeMesh(); A.meshError = null; app.emit('doc', {}); if (m.warnings.length) app.say(m.warnings[0] + (m.warnings.length > 1 ? ' (' + (m.warnings.length - 1) + ' more in Messages)' : '')); return m; } catch (e) { if (!e.cancelled) A.meshError = { sig: app.sig.mesh(), text: e.message }; app.emit('doc', {}); app.error(e); return null; } };
  A.solve = async function (id, silent) {
    const a = app.doc.analyses.find((x) => x.id === id); if (!a) { app.say('Add an analysis first.'); return null; }
    const p = A.problems(a); if (p.length) { A.select(p[0].id); app.say(p[0].text, 'bad'); return null; }
    try {
      const r = await app.run(id), bad = r.ok === false;
      const n = A.primary(); if (!n || n.analysis !== undefined || n.group === 'group') { const first = a.results.find((x) => !x.off && !S.result[x.kind].chart) || a.results.find((x) => !x.off); if (!n || n.group !== 'result' || n.analysis.id !== id) A.select(first ? first.id : 'sol:' + id); }
      if (bad) app.say('The solution stopped before the end. ' + (app.failure(id) || {}).text, 'bad'); else if (!silent) {
        const e = r.stats.engine || '', text = a.name + ' solved in ' + app.num(r.wall || r.stats.time, 3) + ' s' + (/^(All|Both)/.test(e) ? ' on ' + e.toLowerCase() : /^Graphics/.test(e) ? ' on the graphics card' : '') + '.';
        if (r.stats.untimed && r.wall > 5 && !app.pref('askedSpeed')) { app.pref('askedSpeed', true); app.say(text + ' A speed test would show whether the graphics card is quicker.', 'ok', { action: 'Speed test', onAction: () => A.sw.speed(), time: 15000 }); } else app.say(text, 'ok'); // asked once, not after every solve
      }
      return r;
    } catch (e) { if (!e.cancelled) A.select('sol:' + id); app.error(e); return null; }
  };
  A.solveAll = async function () { for (const a of app.doc.analyses) { if (a.off || app.status(a.id) === 'solved') continue; if (!(await A.solve(a.id))) return; } };
  A.findContacts = async function (tol) {
    try {
      const list = await app.rpc('contacts', { tol: tol || 0 }), name = (id) => app.doc.parts.find((p) => p.id === id).name, key = (c) => [c.a, c.b].map((s) => (s && s.items ? s.items.map((i) => i.join(':')).sort().join() : '')).sort().join('|'), have = new Set(app.doc.connections.map(key));
      const fresh = list.filter((c) => !have.has(key(c)));
      if (!list.length) { app.say('No parts touch within the search distance.'); return 0; }
      if (!fresh.length) { app.say('Every touching pair already has a contact.'); return 0; }
      app.edit('Find contacts', (d) => { for (const c of fresh) d.connections.push(S.newConnection('contact', { name: A.uniq(name(c.partA) + ' to ' + name(c.partB), d.connections), a: c.a, b: c.b })); });
      A.select('g:connections'); app.say(fresh.length === 1 ? 'Added 1 bonded contact.' : 'Added ' + fresh.length + ' bonded contacts.', 'ok'); return fresh.length;
    } catch (e) { app.error(e); return 0; }
  };
})();
