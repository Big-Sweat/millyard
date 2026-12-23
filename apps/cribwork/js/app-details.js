/* The settings pane: forms drawn from the schema for whatever is selected, plus the numbers that belong with it. A.details */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze, v3 = TR.v3;
  const det = (A.details = {});
  let pane, body, page = null, pageKey = '';

  A.detailsPane = function () {
    pane = ui.panel({ title: 'Settings', body: null }); body = pane.body;
    for (const e of ['doc', 'select', 'results', 'geom', 'mesh', 'shown', 'probes', 'worker']) app.on(e, () => ui.later('details', draw));
    draw(); return pane;
  };
  /* each kind of item has a page: { key, title, el, update() }. The page stays while its key does, and only updates its values. */
  function draw() {
    if (!body) return;
    const ns = A.sel.map(A.node).filter(Boolean), n = ns[ns.length - 1], key = (ns.length > 1 ? 'many:' + ns.map((q) => q.id).join() : n ? n.group + n.id : '') + app.units;
    if (page && key === pageKey) { page.update(); return; }
    pageKey = key;
    page = !n ? blank() : ns.length > 1 ? manyPage(ns) : (PAGES[n.group] || blank)(n);
    pane.setTitle(page.title); body.replaceChildren(page.el); body.scrollTop = 0;
    if (det.want) { const k = det.want; det.want = null; const f = body.querySelector('[data-k="' + k + '"] .ctl button'); if (f) setTimeout(() => f.isConnected && f.click(), 0); }
  }
  det.focusScope = (k) => { det.want = k; };
  const blank = () => ({ title: 'Settings', el: ui.empty('Select something in the outline to see its settings.'), update() {} });

  /* ---------- field context: how scopes and points get picked ---------- */
  const context = (n, analysis) => ({
    owner: n && n.group === 'part' ? n.obj : analysis || (n && n.obj), analysis, phys: analysis ? S.analysis[analysis.type].phys : 'struct', sets: analysis ? A.sets(analysis) : [],
    editMaterial: (id) => A.select(id),
    scope: { apply: (def) => A.scopeFromPick(def.allow) || (app.say('Pick ' + def.allow.split(' ').join(', ') + ' on the model first.'), null), start: (def, el, set) => { const cur = n && A.node(n.id) ? A.node(n.id).obj[def.k] : null; A.startPick({ allow: def.allow, current: cur, label: (A.node(n.id) || n).label + (n.group === 'connection' ? ', ' + def.label.toLowerCase() : ''), onDone: (sc) => set(sc) }); } },
    point: (def, set) => A.startPick({ point: true, dir: !!def.dir, label: def.dir ? 'Click a face or edge. Its direction is used.' : 'Click a point, corner or round face.', onPoint: set })
  });
  const form = (n, defs, get, change, ctx) => { const f = ui.fields(defs, get(), change, ctx()); f.sync = () => f.refresh(get(), ctx()); return f; };
  const nameDef = { k: 'name', label: 'Name', t: 'text' };
  const probs = (n) => { const el = h('div'); el.sync = () => { const c = A.node(n.id), p = c ? app.check(c.obj, c.group, c.analysis) : []; el.replaceChildren(...p.map((t) => h('div', { class: 'note bad' }, t))); }; el.sync(); return el; };
  const kv = (rows) => h('dl', { class: 'kv' }, rows.filter(Boolean).flatMap(([a, b, l]) => [h('dt', null, a), h('dd', { class: l ? 'l' : null }, b)]));
  const sec = (title, ...kids) => h('section', { class: 'sec' }, title ? h('h3', null, title) : null, kids);
  const all = (title, el, ...parts) => ({ title, el, update() { for (const p of parts) if (p && p.sync) p.sync(); } });

  /* simple page: name plus the schema fields, writing straight to the object */
  function simple(n, defs, title, extra) {
    const get = () => (A.node(n.id) || n).obj, an = () => (n.analysis ? app.doc.analyses.find((a) => a.id === n.analysis.id) : null);
    const p = probs(n), f = form(n, [nameDef, ...defs], get, (k, v) => A.set(n.id, k, v), () => ({ ...context(n, an()), owner: n.group === 'part' ? get() : an() }));
    const el = h('div', null, p, f, extra || null); return all(title, el, p, f, extra);
  }

  const PAGES = {
    load: (n) => simple(n, S.load[n.obj.kind].fields, S.load[n.obj.kind].label, loadExtra(n)),
    connection(n) { const flip = h('div', { class: 'sub' }, ui.button({ label: 'Swap sides', icon: 'undo', onClick: () => app.edit('Swap sides', (d) => { const c = app.find(n.id, d).obj; [c.a, c.b] = [c.b, c.a]; }) })); return simple(n, S.connection[n.obj.kind].fields, S.connection[n.obj.kind].label, S.connection[n.obj.kind].fields.some((f) => f.k === 'b') ? flip : null); },
    meshLocal: (n) => simple(n, S.meshLocal[n.obj.kind].fields, S.meshLocal[n.obj.kind].label),
    coord: (n) => simple(n, S.coord.fields.slice(1), 'Coordinate system'),
    named(n) {
      const get = () => (A.node(n.id) || n).obj, x = h('div', { class: 'sec' });
      x.sync = () => { const o = get(), rule = o.rule; x.replaceChildren(h('h3', null, 'Fill by rule'), h('p', { class: 'muted' }, rule ? 'Follows the geometry: ' + (A.RULES.find((r) => r[0] === rule.by) || ['', ''])[1].toLowerCase() + ' as what you first picked.' : 'Start from one or more picked entities and take everything like them. The group then updates when sizes change.'),
        h('div', { class: 'sub' }, ui.button({ label: 'Choose a rule', disabled: !o.scope || !['face', 'edge'].includes(o.scope.kind), menu: () => A.RULES.filter((r) => r[2].includes(o.scope.kind)).map(([by, label]) => ({ label, onClick: () => { const seed = o.rule ? o.rule.seed : o.scope.items, items = A.grow(by, seed.map((i) => ({ part: i[0], kind: o.scope.kind, id: i[1] })), true).map((i) => [i.part, i.id]); app.edit('Fill by rule', (d) => { const q = app.find(n.id, d).obj; q.rule = { by, seed, any: true }; q.scope.items = items; }); app.say('Now holds ' + app.scopeText({ kind: o.scope.kind, items }) + '.'); } })) }), rule ? ui.button({ label: 'Stop following', kind: 'quiet', onClick: () => A.set(n.id, 'rule', null) }) : null), measures(o.scope)); }; x.sync();
      const f = simple(n, [{ k: 'scope', label: 'Contains', t: 'scope', allow: 'face edge vertex body' }], 'Named selection', x); return f;
    },
    material: (n) => A.materialPage(n, { form, all, sec, context }),
    part: partPage, group: groupPage, analysis: analysisPage, settings: settingsPage, solution: solutionPage, result: resultPage
  };
  const measures = (sc) => { const its = app.scopeItems(sc).map((i) => [i, A.entity(i)]).filter((q) => q[1]); if (!its.length || its[0][0].kind === 'vertex') return null; const k = its[0][0].kind; return kv([k === 'face' ? ['Total area', app.fmt(its.reduce((a, q) => a + q[1].area, 0), 'area')] : k === 'edge' ? ['Total length', app.fmt(its.reduce((a, q) => a + q[1].len, 0), 'length')] : ['Total volume', app.fmt(its.reduce((a, q) => a + q[1].vol, 0), 'volume')]]); };
  function loadExtra(n) { // what the load adds up to, so a pressure can be checked against a force
    const el = h('div'); el.sync = () => { const o = (A.node(n.id) || n).obj; let rows = []; if (o.kind === 'pressure' && typeof o.p === 'number') { const a = app.scopeItems(o.scope).reduce((s, i) => s + ((A.entity(i) || {}).area || 0), 0); if (a) rows = [['Area', app.fmt(a, 'area')], ['Pressure × area', app.fmt(a * o.p, 'force')]]; } if (o.kind === 'bolt' && o.define === 'torque') rows = [['Preload from torque', app.fmt(o.torque / ((o.nut || 0.2) * (o.dia || 1)), 'force')]]; el.replaceChildren(rows.length ? h('section', { class: 'sec' }, kv(rows)) : ''); }; el.sync(); return el;
  }

  /* ---------- parts ---------- */
  function partPage(n) {
    const get = () => (A.node(n.id) || n).obj, o = n.obj, shape = o.src.type === 'shape' && S.shape[o.src.shape], p = probs(n), kids = [p];
    const dims = shape && form(n, shape.fields, () => get().src.p, (k, v) => app.edit('Change ' + n.label, (d) => { app.find(n.id, d).obj.src.p[k] = v; }, { merge: n.id + k }), () => context(n));
    const props = form(n, S.part.fields, get, (k, v) => app.edit('Change ' + n.label, (d) => { const q = app.find(n.id, d).obj; q[k] = v; if (k === 'sec') { const m = { circ: [0.01], pipe: [0.02, 0.002], rect: [0.02, 0.04], box: [0.04, 0.06, 0.003], I: [0.1, 0.2, 0.0056, 0.0085], C: [0.05, 0.1, 0.006, 0.0085], T: [0.1, 0.1, 0.006, 0.0085], L: [0.05, 0.05, 0.005], user: [1e-4, 1e-9, 1e-9, 2e-9] }; q.dims = m[v].map((x) => [x]); } }, { merge: n.id + k }), () => ({ ...context(n), owner: get() }));
    const place = form(n, [{ k: 't', label: 'Move', t: 'vec', q: 'length', d: [0, 0, 0] }, { k: 'r', label: 'Turn about X, Y, Z', t: 'vec', q: 'angle', d: [0, 0, 0] }], () => get().place, (k, v) => app.edit('Move ' + n.label, (d) => { app.find(n.id, d).obj.place[k] = v; }, { merge: n.id + k }), () => context(n));
    const facts = h('div'); facts.sync = () => { const g = A.gpart(n.id), q = get(), m = app.doc.materials.find((x) => x.id === q.mat) || {}, vol = g && partVolume(q, g); facts.replaceChildren(g ? kv([['Size', [0, 1, 2].map((k) => app.fmt(g.bbox[k + 3] - g.bbox[k], 'length', { unit: false })).join(' × ') + ' ' + app.unit('length')], ['Volume', app.fmt(vol, 'volume')], ['Mass', app.fmt(vol * (m.rho || 0), 'mass')], ['Faces, edges, corners', [g.faces.length, g.edges.length, g.verts.length].join(', ')]]) : ''); }; facts.sync();
    const secPic = h('div'); secPic.sync = () => { const q = get(); secPic.replaceChildren(q.kind === 'line' ? sectionPicture(q) : ''); }; secPic.sync();
    if (dims) kids.push(sec(shape.label, dims)); kids.push(sec(null, props, secPic), sec('Position', place), sec('Measures', facts)); if (dims) kids[1].classList.add('first');
    return all('Part', h('div', null, kids), p, dims, props, place, facts, secPic);
  }
  function areaOf(sc, d) { const [a, b, c, e] = d; return { circ: () => Math.PI * a * a, pipe: () => Math.PI * (a * a - (a - b) ** 2), rect: () => a * b, box: () => a * b - (a - 2 * c) * (b - 2 * c), I: () => 2 * a * e + (b - 2 * e) * c, C: () => 2 * a * e + (b - 2 * e) * c, T: () => a * e + (b - e) * c, L: () => (a + b - c) * c, user: () => a }[sc](); }
  function partVolume(q, g) { return g.kind === 'solid' ? g.vol : g.kind === 'surface' ? g.area * (q.thick || 0) : g.edges.reduce((s, e) => s + e.len, 0) * areaOf(q.sec, ui.sizes(q.dims)); }
  A.partVolume = partVolume;
  function sectionPicture(q) { // the beam section, drawn to scale
    const [a, b, c, e] = ui.sizes(q.dims), round = q.sec === 'circ' || q.sec === 'pipe', m = round ? 2 * a : Math.max(a, b);
    if (!(m > 0) || q.sec === 'user') return '';
    const k = 180 / m, poly = (P) => 'M' + P.map((p) => (p[0] * k).toFixed(2) + ' ' + (-p[1] * k).toFixed(2)).join('L') + 'z', rect = (x, y) => poly([[-x / 2, -y / 2], [x / 2, -y / 2], [x / 2, y / 2], [-x / 2, y / 2]]), ring = (r) => { const x = (r * k).toFixed(2); return 'M-' + x + ' 0A' + x + ' ' + x + ' 0 1 0 ' + x + ' 0A' + x + ' ' + x + ' 0 1 0 -' + x + ' 0z'; };
    const w = a / 2, t = b / 2, f = e || 0, g = c / 2;
    const d = { circ: () => ring(a), pipe: () => ring(a) + ring(Math.max(0.001 * a, a - b)), rect: () => rect(a, b), box: () => rect(a, b) + rect(a - 2 * c, b - 2 * c), I: () => poly([[-w, -t], [w, -t], [w, -t + f], [g, -t + f], [g, t - f], [w, t - f], [w, t], [-w, t], [-w, t - f], [-g, t - f], [-g, -t + f], [-w, -t + f]]), C: () => poly([[-w, -t], [w, -t], [w, -t + f], [-w + c, -t + f], [-w + c, t - f], [w, t - f], [w, t], [-w, t]]), T: () => poly([[-g, -t], [g, -t], [g, t - f], [w, t - f], [w, t], [-w, t], [-w, t - f], [-g, t - f]]), L: () => poly([[-w, -t], [w, -t], [w, -t + c], [-w + c, -t + c], [-w + c, t], [-w, t]]) }[q.sec]();
    return h('div', { style: 'padding:0 12px 12px', html: '<svg viewBox="-94 -94 188 188" style="width:104px;height:104px;display:block;margin:auto" role="img" aria-label="Section shape"><path fill-rule="evenodd" fill="var(--line2)" stroke="var(--ink)" stroke-width="2" d="' + d + '"/></svg>' });
  }

  /* ---------- outline groups ---------- */
  function groupPage(n) {
    if (n.id === 'g:geometry') {
      const x = h('div'); x.sync = () => { const g = app.geom(); let mass = 0; const rows = app.doc.parts.map((p) => { const q = g && g.parts.find((z) => z.id === p.id), m = app.doc.materials.find((z) => z.id === p.mat); const kg = q && m && !p.suppressed ? partVolume(p, q) * m.rho : 0; mass += kg; return [p.name, m ? m.name : '–', p.suppressed ? 'left out' : kg]; });
        x.replaceChildren(rows.length ? ui.table({ cols: [{ label: 'Part', type: 'text' }, { label: 'Material', type: 'text' }, { label: 'Mass', q: 'mass' }], rows, onRow: (i) => A.select(app.doc.parts[i].id), height: 300 }) : h('p', { class: 'muted' }, 'No parts yet.'), rows.length ? h('div', { class: 'big' }, h('div', null, h('b', null, app.fmt(mass, 'mass')), h('span', null, 'Total mass'))) : ''); }; x.sync();
      return all('Geometry', h('div', null, h('div', { class: 'sub' }, ui.button({ label: 'Open a file', icon: 'open', onClick: () => A.files.open() }), ui.button({ label: 'Add a shape', icon: 'plus', onClick: () => A.files.shapes() })), h('div', { style: 'padding:10px 12px' }, x)), x);
    }
    if (n.id === 'g:mesh') {
      const f = form(n, S.mesh.fields, () => app.doc.mesh, (k, v) => app.edit('Change mesh settings', (d) => { d.mesh[k] = v; }, { merge: 'mesh' + k }), () => context(n)), x = h('div');
      x.sync = () => { const m = app.mesh(), st = A.state(A.node('g:mesh')); const q = m && m.stats; const names = { tet4: 'Tetrahedra, linear', tet10: 'Tetrahedra, quadratic', hex8: 'Hexahedra, linear', hex20: 'Hexahedra, quadratic', wedge6: 'Wedges, linear', wedge15: 'Wedges, quadratic', pyr5: 'Pyramids, linear', pyr13: 'Pyramids, quadratic', tri3: 'Triangles, linear', tri6: 'Triangles, quadratic', quad4: 'Quads, linear', quad8: 'Quads, quadratic', shl3: 'Shell triangles', shl4: 'Shell quads', beam2: 'Beams' };
        x.replaceChildren(st.mark === 'failed' ? h('div', { class: 'note bad' }, st.why[0]) : st.mark === 'stale' ? h('div', { class: 'note warn' }, 'The model changed after meshing. Mesh again to update.') : '', q ? h('div', { class: 'big' }, h('div', null, h('b', null, q.ne.toLocaleString('en-US')), h('span', null, 'elements')), h('div', null, h('b', null, q.nn.toLocaleString('en-US')), h('span', null, 'nodes'))) : '', q ? kv([...Object.entries(m.types).map(([t, c]) => [names[t] || t, c.toLocaleString('en-US')]), q.qmin != null && ['Worst quality', app.num(q.qmin, 3) + ' of 1'], q.qavg != null && ['Average quality', app.num(q.qavg, 3) + ' of 1'], q.badCount ? ['Poor elements', String(q.badCount)] : null]) : '', ...(m ? m.warnings.map((w) => h('div', { class: 'note warn', style: 'margin:6px 12px' }, w)) : [])); }; x.sync();
      return all('Mesh', h('div', null, h('div', { class: 'sub' }, ui.button({ label: 'Mesh now', icon: 'mesh', onClick: () => A.mesh() }), ui.button({ label: 'Add control', icon: 'plus', menu: () => A.addItems(A.node('g:mesh')) }), ui.button({ label: 'Mesh study', icon: 'chart', title: 'Refine and solve again until the answer settles', onClick: () => A.meshStudy() })), f, x), f, x);
    }
    if (n.id === 'g:connections') {
      const gap = { v: 0 }, x = h('div'); x.sync = () => { const l = app.doc.connections; x.replaceChildren(l.length ? h('div', { style: 'padding:10px 12px' }, ui.table({ cols: [{ label: 'Name', type: 'text' }, { label: 'Kind', type: 'text' }], rows: l.map((c) => [c.name, c.kind === 'contact' ? A.brief({ group: 'connection', obj: c }) : S.connection[c.kind].label]), onRow: (i) => A.select(l[i].id), height: 300 })) : h('div', { class: 'empty' }, h('p', null, 'Parts don’t pass load to each other until something connects them.'))); }; x.sync();
      const auto = form(n, [{ k: 'v', label: 'Search distance', t: 'num', q: 'length', d: 0, tip: '0 picks it from the size of the model.' }], () => gap, (k, v) => { gap.v = v; }, () => context(n));
      return all('Connections', h('div', null, auto, h('div', { class: 'sub' }, ui.button({ label: 'Find contacts', icon: 'search', onClick: () => A.findContacts(gap.v) }), ui.button({ label: 'Add', icon: 'plus', menu: () => A.addItems(n) })), x), x);
    }
    if (n.id === 'g:materials') { const x = h('div', { style: 'padding:10px 12px' }); x.sync = () => { const l = app.doc.materials; x.replaceChildren(ui.table({ cols: [{ label: 'Material', type: 'text' }, { label: 'Young’s modulus', q: 'stress' }, { label: 'Yield', q: 'stress' }], rows: l.map((m) => [m.name, typeof m.E === 'number' ? m.E : 'table', m.Sy || '–']), onRow: (i) => A.select(l[i].id), height: 360 })); }; x.sync(); return all('Materials', h('div', null, h('div', { class: 'sub' }, ui.button({ label: 'Library', icon: 'materials', onClick: () => A.library() }), ui.button({ label: 'New material', icon: 'plus', onClick: () => A.addMaterial() })), x), x); }
    if (n.id === 'g:named') return all('Named selections', ui.empty('Give a group of faces, edges, corners or bodies a name, then use it in loads, contacts and results. Pick something on the model first and it goes in.', { label: 'Add named selection', icon: 'plus', onClick: () => A.addNamed() }));
    return all('Coordinate systems', ui.empty('Loads and results can use their own axes. Pick a face first to place the new axes on it; a round face gives cylindrical axes.', { label: 'Add coordinate system', icon: 'plus', onClick: () => A.addCoord() }));
  }

  /* ---------- analyses ---------- */
  function analysisPage(n) {
    const get = () => app.doc.analyses.find((a) => a.id === n.id) || n.obj, def = S.analysis[n.obj.type], x = h('div'), f = form(n, [nameDef], get, (k, v) => A.set(n.id, k, v), () => context(n, get()));
    const from = linkForm(n, get);
    x.sync = () => { const a = get(), p = A.problems(a), s = app.status(a.id), fail = app.failure(a.id); x.replaceChildren(...p.map((q) => h('div', { class: 'note bad' }, h('button', { type: 'button', class: 'link', on: { click: () => A.select(q.id) } }, q.text))), s === 'stale' ? h('div', { class: 'note warn' }, 'Inputs changed after solving. Solve again to update the results.') : '', s === 'failed' && fail ? h('div', { class: 'note bad' }, h('div', null, fail.text, fail.hint ? h('div', { class: 'muted' }, fail.hint) : null)) : '', s === 'none' && !p.length ? h('div', { class: 'note ok' }, 'Ready to solve.') : ''); }; x.sync();
    const list = h('div'); list.sync = () => { const a = get(); const ls = a.loads; list.replaceChildren(ls.length ? h('div', { style: 'padding:8px 12px' }, ui.table({ cols: [{ label: 'Load or support', type: 'text' }, { label: 'Value', type: 'text' }, { label: 'On', type: 'text' }], rows: ls.map((l) => [l.name, l.off ? 'off' : A.brief(A.node(l.id)), S.load[l.kind].fields.some((q) => q.k === 'scope') ? app.scopeText(l.scope) : 'All bodies']), onRow: (i) => A.select(ls[i].id) })) : ''); }; list.sync();
    return all(def.label, h('div', null, x, f, from || null, h('div', { class: 'sub' }, ui.button({ label: 'Add load or support', icon: 'plus', menu: () => A.loadItems(get()) }), ui.button({ label: 'Add result', icon: 'plus', menu: () => A.resultItems(get()) })), list), x, f, from, list);
  }
  function linkForm(n, get) {
    const a = n.analysis || n.obj, def = S.analysis[a.type]; if (!def.from) return null;
    const opts = () => [['', 'Nothing'], ...app.doc.analyses.filter((q) => q.id !== a.id && def.from.includes(q.type)).map((q) => [q.id, q.name])];
    const f = form(n, [{ k: 'from', label: def.fromLabel || 'Temperatures from', t: 'opt', opts: opts() }], () => ({ from: get().from || '' }), (k, v) => A.link(a.id, v || null), () => context(n, get())); f.style.paddingTop = '0'; return f;
  }
  function settingsPage(n) {
    const get = () => app.doc.analyses.find((a) => a.id === n.analysis.id) || n.analysis, def = S.analysis[n.analysis.type], from = linkForm(n, get);
    const f = form(n, def.fields, () => get().set, (k, v) => app.edit('Change settings', (d) => { d.analyses.find((a) => a.id === n.analysis.id).set[k] = v; }, { merge: n.id + k }), () => ({ ...context(n, get()), owner: get() })); if (from) from.style.paddingTop = '10px'; return all(def.label + ' settings', h('div', null, from, f), from, f);
  }

  /* ---------- solution: the key numbers, the balance, the warnings ---------- */
  function solutionPage(n) {
    const id = n.analysis.id, get = () => app.doc.analyses.find((a) => a.id === id), x = h('div'); let got = null, sig = '';
    x.sync = () => {
      const a = get(), r = app.results[id], s = app.status(id), fail = app.failure(id); if (!a) return;
      const key = s + (r ? r.sig : '') + app.units + !!got; if (key === sig && x.firstChild) return; if (r && (!got || got.sig !== r.sig)) { got = got && got.sig === r.sig ? got : null; app.rpc('summary', { id }).then((q) => { got = { sig: r.sig, q }; x.sync(); }, () => {}); } sig = s + (r ? r.sig : '') + app.units + !!got;
      if (!r) { x.replaceChildren(fail ? h('div', { class: 'note bad' }, h('div', null, fail.text, fail.hint ? h('div', { class: 'muted' }, fail.hint) : null)) : ui.empty('Not solved yet.', { label: 'Solve', kind: 'primary', onClick: () => A.solve(id) })); return; }
      const q = got && got.q, st = r.stats || {}, out = [];
      if (s === 'stale') out.push(h('div', { class: 'note warn' }, 'Inputs changed after solving. Solve again to update.')); if (fail) out.push(h('div', { class: 'note bad' }, fail.text));
      if (q) {
        const big = q.items.filter((i) => i.v != null && !['error'].includes(i.key)).slice(0, 4); out.push(h('div', { class: 'big' }, big.map((i) => h('div', null, h('b', null, app.fmt(i.v, i.q)), h('span', null, i.label)))));
        for (const w of q.warnings) out.push(h('div', { class: 'note warn', style: 'margin:6px 12px' }, w));
        if (r.type === 'modal') out.push(modesTable(r)); if (r.type === 'buckling') out.push(sec('Load multipliers', ui.table({ cols: [{ label: 'Mode' }, { label: 'Multiplier' }], rows: r.sets.map((z, i) => [i + 1, z.factor]) })));
        if (q.reactions && q.reactions.rows.length) { const heat = q.reactions.rows[0].Q !== undefined, most = Math.max(...q.reactions.rows.flatMap((z) => (z.F || [0]).map(Math.abs))); out.push(sec('Reactions', ui.table({ cols: heat ? [{ label: 'Boundary', type: 'text' }, { label: 'Heat flow', q: 'heatFlow' }] : [{ label: 'Support', type: 'text' }, { label: 'X', q: 'force' }, { label: 'Y', q: 'force' }, { label: 'Z', q: 'force' }], rows: q.reactions.rows.map((z) => (heat ? [z.name, z.Q] : [z.name, ...(z.F || [0, 0, 0]).map((x) => (Math.abs(x) < 1e-7 * most ? 0 : x))])), onRow: (i) => q.reactions.rows[i].id && A.select(q.reactions.rows[i].id) }))); }
        const err = q.items.find((i) => i.key === 'error'); if (err) out.push(sec(null, kv([['Estimated mesh error', app.fmt(err.v, 'percent', { digits: 2 })]])));
      }
      const meth = { direct: 'Direct', iterative: 'Iterative', pcg: 'Iterative', ldl: 'Direct' }[st.method] || st.method; out.push(sec('Solve', kv([['Time', app.num(r.wall || st.time, 3) + ' s'], st.eqs && ['Equations', st.eqs.toLocaleString('en-US')], st.engine && ['Solved by', st.engine], meth && ['Method', meth], st.iters && ['Iterations', String(st.iters)], r.sets.length > 1 && ['Result sets', String(r.sets.length)]]), st.why ? h('p', { class: 'muted why' }, 'Automatic chose ' + (/^Graphics/.test(st.why) ? 'the ' : '') + st.why[0].toLowerCase() + st.why.slice(1)) : null));
      out.push(h('div', { class: 'sub', style: 'padding-bottom:12px' }, ui.button({ label: 'Add result', icon: 'plus', menu: () => A.resultItems(get()) }), ui.button({ label: 'Report', icon: 'report', onClick: () => A.report() }), ui.button({ label: 'Export', icon: 'download', onClick: () => A.files.exportMenu(id) }))); x.replaceChildren(...out);
    }; x.sync(); return all('Solution', x, x);
  }
  function modesTable(r) { const p = r.modes && r.modes.part, f = r.sets.map((s) => s.freq); const dir = ['X', 'Y', 'Z'].map((d) => { if (!p || !p.length) return null; const row = p.map ? p : []; return { d, get: (i) => { const e = Array.isArray(row[i]) ? row[i]['XYZ'.indexOf(d)] : row[i]; const z = e && (e[d.toLowerCase()] || e[d] || e); return z && z.ratio != null ? z.ratio : null; } }; }); const has = dir[0] && dir[0].get(0) != null; return sec('Natural frequencies', ui.table({ cols: [{ label: 'Mode' }, { label: 'Frequency', q: 'freq' }, ...(has ? dir.map((d) => ({ label: d.d + ' mass', q: 'percent' })) : [])], rows: f.map((v, i) => [i + 1, v, ...(has ? dir.map((d) => d.get(i)) : [])]), height: 280, onRow: (i) => { const a = A.primary().analysis, res = a.results.find((q) => q.kind === 'deform'); if (res) { A.set(res.id, 'set', i); A.select(res.id); } } })); }

  /* ---------- reactions and point probes: just numbers ---------- */
  const readings = new Map(); app.on('results', () => readings.clear());
  function numbers(o, a) {
    const key = A.fieldKey(o, a), d = readings.get(key), box = h('div');
    const paint = (d) => {
      if (d.err) { box.replaceChildren(h('div', { class: 'note bad' }, d.err)); return; }
      const one = (label, v, q) => h('div', null, h('b', null, app.fmt(v, q)), h('span', null, label));
      if (d.Q !== undefined) box.replaceChildren(h('div', { class: 'big' }, one('Heat flow', d.Q, 'heatFlow')));
      else if (d.F) { const V = o.kind === 'momentR' ? d.M : d.F; box.replaceChildren(h('div', { class: 'big' }, one('Total', d.sum, d.q)), kv(['X', 'Y', 'Z'].map((c, i) => [c, app.fmt(V[i], d.q)]))); }
      else box.replaceChildren(h('div', { class: 'big' }, one(d.label || 'Value', d.v, d.q)), d.vec ? kv(['X', 'Y', 'Z'].map((c, i) => [c, app.fmt(d.vec[i], d.q)])) : '', d.inside === false ? h('div', { class: 'note warn' }, 'This point is outside the model.') : '');
    };
    if (d) paint(d); else app.rpc('post', { fn: o.kind === 'probe' ? 'probe' : 'reaction', id: a.id, args: [o] }).then((q) => { readings.set(key, q); paint(q); }, (e) => { if (!e.cancelled) { const q = { err: e.message }; readings.set(key, q); paint(q); } });
    return box;
  }

  /* ---------- one result ---------- */
  function resultPage(n) {
    const def = S.result[n.obj.kind], a = n.analysis, get = () => (A.node(n.id) || n).obj, x = h('div'), rg = h('div');
    x.sync = () => {
      const o = get(), r = app.results[a.id], s = app.status(a.id), out = [], sh = A.stage && A.stage.shown(), f = sh && sh.res && sh.res.id === o.id && sh.f;
      if (!r) out.push(h('div', { class: 'sub' }, ui.button({ label: 'Solve ' + a.name, kind: 'primary', disabled: !!app.job, onClick: () => A.solve(a.id) }))); else if (s === 'stale') out.push(h('div', { class: 'note warn' }, 'These values are from before the last change. Solve again to update.')); if (A.resultError[o.id]) out.push(h('div', { class: 'note bad' }, A.resultError[o.id]));
      if (f) {
        const q = f.q || A.quantity(o), at = (w) => (w && w.x != null ? [w.x, w.y, w.z].map((c) => app.fmt(c, 'length', { unit: false, digits: 3 })).join(', ') + ' ' + app.unit('length') : ''), partN = (w) => { const p = w && app.doc.parts.find((z) => z.id === w.part); return p ? p.name : ''; };
        out.push(h('div', { class: 'big' }, h('div', { title: at(f.maxAt) }, h('b', null, app.fmt(f.max, q)), h('span', null, 'Largest' + (partN(f.maxAt) ? ', ' + partN(f.maxAt) : ''))), h('div', { title: at(f.minAt) }, h('b', null, app.fmt(f.min, q)), h('span', null, 'Smallest' + (partN(f.minAt) ? ', ' + partN(f.minAt) : '')))));
        for (const w of f.notes || []) out.push(h('div', { class: 'note', style: 'margin:6px 12px' }, w)); if (sh.d && sh.d.max && !f.rel) out.push(kv([['Deformation drawn', app.num(A.stage.scaleOf(sh.d), 3) + ' ×']]));
      }
      if (r && def.probe && !app.check(o, 'result', a).length) out.push(numbers(o, a));
      const pr = A.stage && A.stage.probes.get(o.id); if (pr && pr.length && f) out.push(sec('Probes', ui.table({ cols: [{ label: 'X', q: 'length' }, { label: 'Y', q: 'length' }, { label: 'Z', q: 'length' }, { label: 'Value', q: f.q || A.quantity(o) }], rows: pr.map((p) => [...p.p, A.stage.valueAt(p.node)]) }), h('div', { class: 'sub' }, ui.button({ label: 'Clear probes', onClick: () => A.stage.clearProbes(o.id) })))); else if (f) out.push(h('div', { class: 'sub' }, ui.button({ label: 'Probe values', icon: 'probe', title: 'Click on the model to read values (P)', onClick: () => A.stage.toggleProbe(true) }), ui.button({ label: 'Export values', icon: 'download', onClick: () => A.files.exportResult(a.id, o) })));
      x.replaceChildren(...out);
    }; x.sync();
    rg.sync = () => { // colour range of the legend
      const o = get(), sh = A.stage && A.stage.shown(), f = sh && sh.res && sh.res.id === o.id && sh.f; if (!f) { rg.replaceChildren(); return; } const cur = A.stage.ranges.get(o.id), q = f.q || A.quantity(o), set = (k) => (v) => { const c = A.stage.ranges.get(o.id) || { lo: f.min, hi: f.max }, z = { ...c, [k]: v }; if (z.lo >= z.hi) { app.say('The lower end must be below the upper end.', 'bad'); rg.sync(); return; } A.stage.setRange(o.id, z); rg.sync(); };
      rg.replaceChildren(sec('Color range', h('div', { class: 'fields' }, h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Highest'), ui.num({ value: cur ? cur.hi : f.max, q, digits: 5, label: 'Highest', onChange: set('hi') })), h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Lowest'), ui.num({ value: cur ? cur.lo : f.min, q, digits: 5, label: 'Lowest', onChange: set('lo') })), cur ? h('div', null, ui.button({ label: 'Back to automatic', kind: 'quiet', onClick: () => { A.stage.setRange(o.id, null); rg.sync(); } })) : null)));
    }; rg.sync();
    const p = simple(n, def.fields, def.label); const el = h('div', null, x, p.el, rg); return { title: def.label, el, update() { x.sync(); p.update(); rg.sync(); } };
  }

  /* ---------- several items: edit what they share ---------- */
  function manyPage(ns) {
    const g = ns[0].group, same = ns.every((n) => n.group === g && (g === 'part' ? n.obj.kind === ns[0].obj.kind : n.obj && n.obj.kind === ns[0].obj.kind)), ids = ns.map((n) => n.id); let f = null;
    const defs = !same ? null : g === 'part' ? S.part.fields.filter((d) => d.k !== 'name') : ['load', 'connection', 'result', 'meshLocal'].includes(g) ? S[g][ns[0].obj.kind].fields.filter((d) => d.t !== 'scope') : null;
    if (defs) f = form(ns[0], defs, () => (A.node(ids[0]) || ns[0]).obj, (k, v) => app.edit('Change ' + ids.length + ' items', (d) => { for (const id of ids) { const r = app.find(id, d); if (r) r.obj[k] = v; } }), () => ({ ...context(ns[0], ns[0].analysis), owner: g === 'part' ? ns[0].obj : ns[0].analysis }));
    const el = h('div', null, h('div', { class: 'sub' }, ui.button({ label: 'Duplicate', icon: 'copy', onClick: () => A.duplicate(ids) }), ui.button({ label: 'Turn off or on', icon: 'off', onClick: () => A.toggleOff(ids) }), ui.button({ label: 'Delete', icon: 'trash', onClick: () => A.remove(ids) })), f ? h('p', { class: 'muted', style: 'padding:10px 12px 0' }, 'A change here goes to all ' + ids.length + '. The values shown are from “' + ns[0].label + '”.') : null, f); return all(ids.length + ' items', el, f);
  }
  void v3;
})();
