/* The 3D stage of Analyze: toolbar, picking, highlights and load symbols, results on the model, sections, probes, compare. A.stage */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze, v3 = TR.v3;
  const COLORS = { Supports: 's1', Loads: 'accent', Inertia: 's4', Thermal: 's2' };

  /* stands in when WebGL is off, so the rest of the app keeps working */
  class NoViewer {
    constructor(canvas, over) { this.pickKind = 'face'; this.mode = 'geometry'; over.append(h('div', { class: 'empty', style: 'position:absolute;inset:0;align-items:center;justify-content:center;text-align:center' }, h('p', null, 'The 3D view needs WebGL 2, which is off or missing in this browser. Everything else still works.'))); }
    on() {}
  }
  for (const m of 'setTheme setParts setMesh setField setDeform play stop setSelection setHighlight setSymbols setProbes setExtremes setSection setCap fit view toImage resize dispose'.split(' ')) NoViewer.prototype[m] = function () {};
  const makeViewer = (canvas, over) => { try { if (!TR.Viewer) throw Error('no viewer'); return new TR.Viewer(canvas, over); } catch (e) { console.warn('3D view:', e && e.message); return new NoViewer(canvas, over); } };
  A.makeViewer = makeViewer;

  const D = (A.display = Object.assign({ edges: true, undeformed: 'none', style: 'bands', bands: 9, map: 'clear', extremes: true, symbols: true, scale: 'auto' }, app.pref('display'))); D.probe = false;
  const keep = () => { const { probe, ...o } = D; app.pref('display', o); };

  let v = null, view, over, bar, strip, pickBar, info, sectionBar, startBox, halves, picked = [], pick = null, hidden = new Set(), section = null, playing = false, shown = null, token = 0, second = null;
  const st = (A.stage = {});
  let settled = 0, going = false; const trail = []; // cameras that were rested on, for "previous view"
  st.picked = () => picked.slice();
  const ranges = (st.ranges = new Map()), probes = (st.probes = new Map()); // by result id

  A.stagePane = function () {
    const canvas = h('canvas', { tabIndex: 0, 'aria-label': '3D view of the model' }); over = h('div', { class: 'over' });
    view = h('div', { class: 'view' }, canvas, over); halves = h('div', { class: 'halves' }, view);
    pickBar = h('div', { class: 'picking', hidden: true }); sectionBar = h('div', { class: 'picking', hidden: true, style: 'bottom:auto;top:10px;border-color:var(--line2)' }); info = h('div', { class: 'chip', style: 'position:absolute;left:116px;bottom:12px;z-index:2;pointer-events:none;background:var(--panel);max-width:calc(100% - 260px);overflow:hidden', hidden: true }); startBox = h('div', { class: 'start', hidden: true });
    view.append(startBox, info, pickBar, sectionBar);
    strip = h('div', { class: 'strip', hidden: true });
    bar = h('div', { class: 'stagebar', role: 'toolbar', 'aria-label': 'View and solve' });
    v = st.viewer = app.viewer = makeViewer(canvas, over);
    v.setTheme(app.viewerTheme()); buildBar();
    v.setUnits && v.setUnits(app.units);
    v.on('hover', (e) => { st.hot = e && e.part ? e.part : null; }); canvas.addEventListener('pointerenter', () => { st.over = true; }); canvas.addEventListener('pointerleave', () => { st.over = false; st.hot = null; }); canvas.addEventListener('pointermove', (e) => { st.mouse = { x: e.clientX, y: e.clientY }; }, { passive: true });
    v.on('viewchange', () => { clearTimeout(settled); settled = setTimeout(() => { const c = v.getCamera && v.getCamera(); if (!c || !c.t) return; if (trail.length && !going) { const p = trail[trail.length - 1]; if (JSON.stringify(p) === JSON.stringify(c)) return; } going = false; trail.push(c); if (trail.length > 30) trail.shift(); }, 350); });
    v.on('pick', onPick); v.on('context', onContext); v.on('probe', onProbe);
    v.on('legend', (e) => { if (!shown || !shown.res) return false; ranges.set(shown.res.id, { lo: e.min, hi: e.max }); ui.later('range', () => app.emit('shown', shown)); });
    v.on('section', (e) => { if (!section) return; const p = e.planes && e.planes[0]; if (p) { section.at = p.o[section.axis]; section.pos.textContent = app.fmt(section.at, 'length'); } if (e.done) capSection(); });
    app.on('theme', () => { v.setTheme(app.viewerTheme()); if (second) second.v.setTheme(app.viewerTheme()); refresh(true); });
    app.on('geom', () => { parts(); refresh(); }); app.on('mesh', () => refresh()); app.on('results', () => { refresh(); paintBar(); }); app.on('select', () => { A.stopPick(); refresh(); }); app.on('job', job);
    let gsig = '';
    app.on('doc', () => {
      paintBar(); if (v.setUnits) v.setUnits(app.units); const sig = app.sig.geom();
      if (sig !== gsig) { gsig = sig; if (app.doc.parts.some((p) => !p.suppressed)) { const first = !app.geom(); app.build().then(() => { if (first) st.fit(); }, (e) => { if (!e.cancelled) { A.geomError = e.message; app.error(e); } }); } else { parts(true); refresh(); } }
      else { parts(); refresh(); }
    });
    app.on('load', () => { hidden.clear(); ranges.clear(); probes.clear(); section = null; sectionBar.hidden = true; picked = []; st.compare(null); gsig = ''; });
    return h('div', null, bar, halves, strip);
  };

  /* ---------- toolbar ---------- */
  let kinds, kindPick, meshB, solveB, probeB, extB, playB, scaleS, resultTools;
  const tip = (el, text, id) => A.sw.tip(el, text, id), KN = { face: 'Faces', edge: 'Edges', vertex: 'Corners', body: 'Bodies' };
  const kindItems = () => ['face', 'edge', 'vertex', 'body'].map((k) => ({ label: KN[k], icon: k, key: A.sw.keyText(k), checked: v.pickKind === k, disabled: !!pick && !!pick.allow && !pick.allow.includes(k), onClick: () => st.kind(k) }));
  const viewItems = () => [...[['iso', 'Angled', 'iso'], ['x', 'From +X', 'xp'], ['-x', 'From −X', 'xm'], ['y', 'From +Y', 'yp'], ['-y', 'From −Y', 'ym'], ['z', 'From +Z', 'zp'], ['-z', 'From −Z', 'zm']].map(([d, label, id]) => ({ label, key: A.sw.keyText(id), onClick: () => st.view(d) })), '-', { label: 'Straight at the picked face', key: A.sw.keyText('normalTo'), disabled: !(picked[0] && picked[0].kind === 'face'), onClick: () => st.normalTo() }, { label: 'Previous view', key: A.sw.keyText('back'), onClick: () => st.back() }];
  function buildBar() {
    kinds = h('div', { class: 'bar kinds', role: 'group', 'aria-label': 'What a click selects' });
    for (const [k, icon, t] of [['face', 'face', 'faces'], ['edge', 'edge', 'edges'], ['vertex', 'vertex', 'corners'], ['body', 'body', 'bodies']]) { const b = tip(ui.button({ icon, kind: 'quiet', title: 'Pick ' + t, pressed: k === 'face', onClick: () => st.kind(k) }), 'Pick ' + t, k); b.dataset.k = k; kinds.append(b); }
    kindPick = ui.button({ icon: 'face', kind: 'quiet', title: 'What a tap picks', menu: kindItems }); kindPick.classList.add('kindpick');
    const views = ui.button({ icon: 'view', kind: 'quiet', title: 'Views', menu: () => [{ label: 'Fit', key: A.sw.keyText('fit'), icon: 'fit', onClick: st.fit }, { label: 'Zoom to what is picked', key: A.sw.keyText('fitPicked'), icon: 'target', disabled: !picked.length, onClick: () => st.fitPicked() }, '-', ...viewItems()] });
    const disp = ui.button({ icon: 'layers', kind: 'quiet', title: 'Display', menu: displayMenu });
    probeB = tip(ui.button({ icon: 'probe', kind: 'quiet', title: 'Probe', pressed: false, onClick: () => st.toggleProbe() }), 'Probe values by clicking', 'probe');
    extB = tip(ui.button({ icon: 'minmax', kind: 'quiet', title: 'Largest', pressed: D.extremes, onClick: () => st.toggleExtremes() }), 'Largest and smallest', 'extremes'); extB.classList.add('extremes');
    playB = tip(ui.button({ icon: 'play', kind: 'quiet', title: 'Animate', onClick: () => st.play() }), 'Animate or pause', 'play');
    scaleS = ui.select({ label: 'Deformation scale', options: [['auto', 'Auto scale'], ['1', 'True scale'], ['a0.5', '0.5 auto'], ['a2', '2 auto'], ['a5', '5 auto'], ['0', 'Undeformed'], ['ask', 'Other…']], value: D.scale, onChange: async (x) => { if (x === 'ask') { const t = await ui.ask('Times the true deformation', '10', { ok: 'Use' }); const n = parseFloat(t); if (n >= 0) { x = String(n); if (!scaleS.opts.some((q) => q[0] === x)) scaleS.setOptions([...scaleS.opts.slice(0, -1), [x, app.num(n) + ' ×'], ['ask', 'Other…']], x); } else { scaleS.set(D.scale); return; } } D.scale = x; keep(); refresh(); } }); scaleS.title = 'Deformation scale';
    resultTools = h('div', { class: 'bar tools' }, h('span', { class: 'div' }), scaleS, playB, probeB, extB);
    const more = ui.button({ icon: 'more', kind: 'quiet', title: 'More view tools', menu: () => [{ label: 'Cut with a plane', icon: 'section', key: A.sw.keyText('section'), onClick: () => st.section(!section) }, { label: 'Compare two results…', icon: 'compare', onClick: () => (second ? st.compare(null) : askCompare()), disabled: !Object.keys(app.results).length }, { label: 'Save a picture', icon: 'camera', onClick: () => st.save() }, '-', { label: hidden.size ? 'Show all bodies' : 'Hide picked bodies', icon: hidden.size ? 'eye' : 'eyeOff', key: A.sw.keyText(hidden.size ? 'showAll' : 'hide'), onClick: () => (hidden.size ? st.showAll() : st.hidePicked()) }] });
    meshB = ui.button({ label: 'Mesh', icon: 'mesh', title: 'Mesh the model (M)', onClick: () => A.mesh() });
    solveB = ui.button({ label: 'Solve', kind: 'primary', title: 'Solve the current analysis (F9)', onClick: () => (app.job ? app.cancel() : A.solveCurrent()) });
    const solveMenu = ui.button({ icon: 'caret', kind: 'primary', title: 'Solve options', menu: () => [...app.doc.analyses.map((a) => ({ label: 'Solve ' + a.name, icon: a.type, disabled: !!app.job, desc: { solved: 'Up to date', stale: 'Out of date', failed: 'Failed last time', none: 'Not solved yet', solving: 'Solving' }[app.status(a.id)], onClick: () => A.solve(a.id) })), '-', { label: 'Solve everything that needs it', icon: 'solution', disabled: !!app.job || !app.doc.analyses.length, onClick: () => A.solveAll() }, { label: 'Stop', icon: 'stop', disabled: !app.job, onClick: () => app.cancel() }] });
    solveB.style.borderRadius = '3px 0 0 3px'; solveMenu.style.cssText = 'border-radius:0 3px 3px 0;margin-left:-1px;width:24px;border-left-color:color-mix(in srgb, var(--onaccent) 35%, var(--accent))';
    const fitB = tip(ui.button({ icon: 'fit', kind: 'quiet', title: 'Fit', onClick: () => st.fit() }), 'Fit the model in view', 'fit'); fitB.classList.add('fit'); meshB.classList.add('mesh');
    bar.append(kinds, kindPick, h('span', { class: 'div' }), fitB, views, disp, more, resultTools, h('span', { class: 'grow' }), meshB, h('span', { class: 'bar', style: 'gap:0;margin-left:4px' }, solveB, solveMenu));
  }
  function displayMenu() {
    const set = (k, x) => () => { D[k] = x; keep(); refresh(true); };
    return [{ label: 'Mesh lines on results', checked: D.edges, onClick: set('edges', !D.edges) }, { label: 'Load and support symbols', checked: D.symbols, onClick: set('symbols', !D.symbols) }, { label: 'Largest and smallest', key: A.sw.keyText('extremes'), checked: D.extremes, onClick: () => st.toggleExtremes() }, '-', { head: 'Deformation' }, ...[['auto', 'Automatic scale'], ['1', 'True scale'], ['a5', 'Five times automatic'], ['0', 'Undeformed']].map(([x, label]) => ({ label, checked: D.scale === x, onClick: () => { scaleS.set(x); set('scale', x)(); } })), '-', { head: 'Before deformation' }, { label: 'Hidden', checked: D.undeformed === 'none', onClick: set('undeformed', 'none') }, { label: 'Outline', checked: D.undeformed === 'wire', onClick: set('undeformed', 'wire') }, { label: 'See-through', checked: D.undeformed === 'ghost', onClick: set('undeformed', 'ghost') }, '-', { head: 'Colors' }, { label: 'Bands', checked: D.style === 'bands', onClick: set('style', 'bands') }, { label: 'Smooth', checked: D.style === 'smooth', onClick: set('style', 'smooth') }, { label: 'Contour lines', checked: D.style === 'iso', onClick: set('style', 'iso') }, ...Object.entries((TR.Viewer && TR.Viewer.maps) || {}).map(([id, m]) => ({ label: m.label, checked: D.map === id, onClick: set('map', id) })), { label: 'Number of bands…', disabled: D.style === 'smooth', onClick: async () => { const n = parseInt(await ui.ask('Number of color bands', String(D.bands), { ok: 'Use' }), 10); if (n >= 3 && n <= 20) set('bands', n)(); } }];
  }
  function paintBar() {
    if (!bar) return; const busy = app.job, sb = solveB.querySelector('span');
    sb.textContent = busy ? 'Stop' : 'Solve'; const n = A.primary(), a = current(); solveB.disabled = !busy && !a; meshB.disabled = !!busy || !app.doc.parts.length; meshB.title = app.meshStale() ? 'The model changed. Mesh again (' + A.sw.keyText('mesh') + ')' : 'Mesh the model (' + A.sw.keyText('mesh') + ')';
    solveB.title = busy ? 'Stop' : a ? 'Solve ' + a.name + ' (' + A.sw.keyText('solve') + ')' : 'Add an analysis first';
    resultTools.hidden = !(shown && shown.kind === 'result'); void n;
  }
  const current = () => { const n = A.primary(); return (n && n.analysis) || app.doc.analyses.find((a) => !a.off && app.status(a.id) !== 'solved') || app.doc.analyses[0] || null; };
  A.current = current;
  A.solveCurrent = () => { if (app.job) return; const a = current(); if (a) return A.solve(a.id); app.say('Add an analysis first. Use Add in the outline.'); };

  /* ---------- progress ---------- */
  let prog, ptext, pname;
  function job(j) {
    paintBar();
    if (!j) { strip.hidden = true; return; }
    if (!prog) { prog = ui.progress(); ptext = h('span', { class: 'grow clip muted' }); pname = h('b'); strip.append(prog, h('div', { class: 'row' }, pname, ptext, ui.button({ label: 'Stop', kind: 'quiet', icon: 'stop', onClick: () => app.cancel() }))); }
    strip.hidden = false; const a = j.id && app.doc.analyses.find((x) => x.id === j.id); pname.textContent = a ? a.name : 'Mesh'; ptext.textContent = j.text || ''; prog.set(j.pct);
  }

  /* ---------- parts and highlights ---------- */
  let partsKey = '';
  function parts(force) {
    const g = app.geom(), key = (g ? g.sig : '') + app.doc.parts.map((p) => p.name + p.suppressed + p.mat).join() + app.doc.materials.map((m) => m.color).join() + [...hidden].join();
    if (key === partsKey && !force) return; partsKey = key;
    const live = new Map(app.doc.parts.filter((p) => !p.suppressed).map((p) => [p.id, p]));
    v.setParts(!g ? [] : g.parts.filter((p) => live.has(p.id)).map((p) => { const d = live.get(p.id), m = app.doc.materials.find((x) => x.id === d.mat); return { id: p.id, kind: p.kind, name: d.name, color: (m && m.color) || '#9aa5a8', visible: !hidden.has(p.id), V: Float32Array.from(p.V), T: p.T, TF: p.TF, edges: p.edges.map((e) => ({ id: e.id, P: e.P })), verts: p.verts, sec: d.sec, dims: d.dims, thick: d.thick }; }));
    if (second) second.v.setParts([]);
  }
  const col = (name) => app.theme()[name];
  const blend = (a, b, t) => { const p = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)), u = p(a), w = p(b); return '#' + u.map((x, i) => Math.round(x + (w[i] - x) * t).toString(16).padStart(2, '0')).join(''); };
  function highlights(n) {
    const out = [], add = (scope, color, label) => { const items = app.scopeItems(scope); if (items.length) out.push({ items, color: col(color), label }); };
    if (!n) return out;
    if (n.group === 'part') { const m = app.doc.materials.find((x) => x.id === n.obj.mat); out.push({ items: [{ part: n.id, kind: 'body', id: 0 }], color: blend((m && m.color) || '#9aa5a8', col('accent'), 0.42) }); }
    if (n.group === 'load' && n.obj.scope && n.obj.scope.kind !== 'all') add(n.obj.scope, COLORS[S.load[n.obj.kind].group], D.symbols ? '' : n.label);
    if (n.group === 'connection') { add(n.obj.a, 's1', n.obj.kind === 'contact' ? 'Contact' : 'First'); add(n.obj.b, 's2', n.obj.kind === 'contact' ? 'Target' : 'Second'); }
    if (n.group === 'named' || n.group === 'meshLocal') add(n.obj.scope, 'accent', n.label);
    if (n.group === 'result' && n.obj.scope && n.obj.scope.kind !== 'all' && S.result[n.obj.kind].chart) add(n.obj.scope, 'accent', n.label);
    if (n.group === 'group' && n.id === 'g:connections') app.doc.connections.filter((c) => !c.off).forEach((c, i) => { add(c.a, 's' + ((i % 6) + 1), c.name); add(c.b, 's' + ((i % 6) + 1)); });
    return out;
  }
  /* arrows and marks for loads and supports */
  function symbols(n) {
    const g = app.geom(), out = []; if (!g || !D.symbols || !n) return out;
    const a = n.analysis; let list = [];
    if (n.group === 'load') list = [n.obj]; else if (a && n.group !== 'result' && !(n.group === 'solution' && app.results[a.id])) list = a.loads.filter((l) => !l.off);
    const t1 = 1e9;
    for (const l of list) {
      const def = S.load[l.kind], color = col(COLORS[def.group]), its = app.scopeItems(l.scope).filter((i) => i.kind !== 'body'), body = app.scopeItems(l.scope).filter((i) => i.kind === 'body'), brief = A.brief(A.node(l.id) || { obj: l, group: 'load', analysis: a }), label = l.name + (brief ? ', ' + brief : '');
      /* the viewer spreads a symbol over the picked faces and edges; bodies and whole-model loads get one at the centre */
      const spread = its.length ? { on: its } : { at: body.length && l.scope.kind !== 'all' ? body.map((i) => (A.gpart(i.part) || {}).c).filter(Boolean) : [centreAll(g)] };
      let vec = null; try { if ('by' in l) { vec = TR.loadVec(l, t1, [0, 0, 0], 0, TR.csys(app.doc, l.cs).R); if (!v3.len(vec)) vec = l.dir; } } catch (e) { /* formula not finished */ }
      const push = (kind, dir, extra) => out.push(Object.assign({ kind, dir: dir || undefined, color, label }, spread, extra));
      if (['force', 'remoteForce', 'bearing', 'linePressure', 'accel'].includes(l.kind)) { if (l.at) { if (its.length) out.push({ kind: 'spider', at: l.at, to: its.map((i) => st.spot(i)).filter(Boolean), color }); out.push({ kind: 'force', at: l.at, dir: vec, color, label }); } else push(l.kind === 'accel' ? 'accel' : 'force', vec); }
      else if (l.kind === 'pressure') push('pressure', l.dirBy === 'vector' ? l.dir : typeof l.p === 'number' && l.p < 0 ? 'out' : 'in');
      else if (l.kind === 'hydro') push('pressure', 'in'); else if (['gravity', 'baseExc', 'psdIn', 'spectrumIn'].includes(l.kind)) push('gravity', l.dir);
      else if (l.kind === 'moment') push('moment', vec); else if (l.kind === 'rotvel' || l.kind === 'rotacc') out.push({ kind: 'rotvel', at: l.o || [0, 0, 0], dir: l.dir, color, label });
      else if (l.kind === 'bolt') push('bolt', l.axis || (its[0] && A.direction(its[0]))); else if (['fixed', 'fixedRot'].includes(l.kind)) push('fixed'); else if (l.kind === 'simpleSup' || l.kind === 'cylSup') push('pin'); else if (l.kind === 'remoteDisp') { if (l.at && its.length) out.push({ kind: 'spider', at: l.at, to: its.map((i) => st.spot(i)).filter(Boolean), color }); push('fixed'); }
      else if (l.kind === 'disp') { const d = [l.ux, l.uy, l.uz].map((q) => (typeof q === 'number' ? q : 0)); if (v3.len(d)) push('disp', v3.unit(d)); else push([l.ux, l.uy, l.uz].every((q) => q != null) ? 'fixed' : 'roller'); } else if (['frictionless', 'compOnly'].includes(l.kind)) push('roller'); else if (l.kind === 'elasticSup') push('spring');
      else if (l.kind === 'convection' || l.kind === 'radiation') push('convection', 'out'); else if (l.kind === 'heatFlux' || l.kind === 'heatFlow') push('flux', 'in'); else if (['temp', 'tempLoad', 'heatGen'].includes(l.kind)) push('temp');
    }
    if (n.group === 'connection') { const c = n.obj, p = A.centre(app.scopeItems(c.a)), q = A.centre(app.scopeItems(c.b)); const at = p || q; if (at && c.kind === 'spring') out.push({ kind: 'spring', at, dir: q && p ? v3.unit(v3.sub(q, p)) : [0, 0, 1], color: col('s1'), label: c.name }); if (at && c.kind === 'joint') out.push({ kind: 'joint', at, dir: c.axis || [0, 0, 1], color: col('s1'), label: c.name }); if (at && c.kind === 'pointMass') out.push({ kind: 'mass', at: c.at || at, dir: [0, 0, 1], color: col('s1'), label: c.name + ', ' + app.fmt(c.m, 'mass') }); }
    if (n.group === 'coord') out.push({ kind: 'axes', at: n.obj.o, R: TR.csys(app.doc, n.id).R, size: 70, label: n.label });
    if (n.group === 'result') { const r = n.obj; if (r.kind === 'path') out.push({ kind: 'point', at: r.a, dir: [0, 0, 1], color: col('accent'), label: 'Start' }, { kind: 'point', at: r.b, dir: [0, 0, 1], color: col('accent'), label: 'End' }); if (r.kind === 'probe') out.push({ kind: 'point', at: r.p, dir: [0, 0, 1], color: col('accent'), label: r.name }); }
    return out;
  }
  const centreAll = (g) => { const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (const p of g.parts) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], p.bbox[k]); b[k + 3] = Math.max(b[k + 3], p.bbox[k + 3]); } return [0, 1, 2].map((k) => (b[k] + b[k + 3]) / 2); };
  st.size = () => { const g = app.geom(); if (!g || !g.parts.length) return 1; const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (const p of g.parts) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], p.bbox[k]); b[k + 3] = Math.max(b[k + 3], p.bbox[k + 3]); } return Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]); };
  /* a point that lies on the entity, near its middle */
  st.spot = function (it) {
    const e = A.entity(it); if (!e) return null; if (it.kind !== 'face') return A.centre([it]);
    const p = A.gpart(it.part); let best = null, bd = 1e99;
    for (let t = 0; t < p.TF.length; t++) { if (p.TF[t] !== it.id) continue; const c = [0, 0, 0]; for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) c[j] += p.V[3 * p.T[3 * t + k] + j] / 3; const d = v3.len(v3.sub(c, e.c)); if (d < bd) { bd = d; best = c; } }
    return best;
  };
  function surfaceNormal(it) { if (it.kind !== 'face') return null; const e = A.entity(it); if (!e) return null; if (e.n) return e.n; const p = A.gpart(it.part), s = st.spot(it); let best = null, bd = 1e99; for (let t = 0; t < p.TF.length; t++) { if (p.TF[t] !== it.id) continue; const P = [0, 1, 2].map((k) => { const i = 3 * p.T[3 * t + k]; return [p.V[i], p.V[i + 1], p.V[i + 2]]; }), c = v3.mul(v3.add(v3.add(P[0], P[1]), P[2]), 1 / 3), d = v3.len(v3.sub(c, s)); if (d < bd) { bd = d; best = v3.unit(v3.cross(v3.sub(P[1], P[0]), v3.sub(P[2], P[0]))); } } return best; }

  /* ---------- what the view shows for the selected outline item ---------- */
  function refresh() { ui.later('stage', draw); }
  st.refresh = refresh;
  async function draw() {
    if (!v || !A.sel) return; const my = ++token, n = A.primary();
    startBox.hidden = app.doc.parts.length > 0; if (!startBox.hidden && !startBox.firstChild) startCard();
    v.setSelection(picked);
    const r = n && n.analysis && app.results[n.analysis.id];
    const wantsResult = n && r && (n.group === 'result' || n.group === 'solution');
    if (!wantsResult) {
      if (playing) st.play(false);
      shown = { kind: n && n.id === 'g:mesh' || (n && n.group === 'meshLocal') ? 'mesh' : 'geometry' };
      const m = app.mesh();
      v.edges = 'auto'; if (v.setVectors) v.setVectors(null); v.setField(null); v.setDeform(null); v.setExtremes(null); v.setProbes([]); if (v.setCap) v.setCap(null);
      if (shown.kind === 'mesh' && m && !app.meshStale()) { setMesh(v, m); v.mode = 'mesh'; } else v.mode = 'geometry';
      v.setHighlight(pick ? [] : highlights(n)); v.setSymbols(symbols(n)); paintBar(); apply(); return;
    }
    const a = n.analysis; let res = n.group === 'result' ? n.obj : a.results.find((x) => !x.off && !S.result[x.kind].chart && !S.result[x.kind].probe) || null;
    if (res && (res.off || app.check(res, 'result', a).length)) res = null;
    const plain = res && !S.result[res.kind].chart && !S.result[res.kind].probe, carrier = plain ? res : null;
    try {
      const set = res && 'set' in res ? res.set : 'last', f = carrier ? await A.field(carrier, a) : null; if (my !== token || app.results[a.id] !== r) return;
      const d = S.analysis[a.type].phys === 'heat' ? null : await st.deform(a, set === 'max' && f && f.maxAt && f.maxAt.set != null ? f.maxAt.set : set);
      if (my !== token) return;
      delete A.resultError[res && res.id];
      shown = { kind: 'result', res: carrier, a, f, d, n }; setMesh(v, r.mesh || app.mesh()); v.mode = f ? 'result' : 'mesh'; paintField(v, shown); paintDeform(v, shown); marks(); if (section) capSection();
      v.setHighlight(highlights(n).filter(() => !f)); v.setSymbols(symbols(n)); apply(); paintBar(); app.emit('shown', shown);
      if (playing) st.play(true);
    } catch (e) { if (my !== token || e.cancelled || app.results[a.id] !== r) return; if (res) A.resultError[res.id] = e.message; shown = { kind: 'geometry' }; v.setField(null); v.setDeform(null); v.mode = 'geometry'; v.setHighlight(highlights(n)); v.setSymbols([]); apply(); paintBar(); app.emit('shown', null); app.emit('doc', {}); if (!e.plain) console.error(e); }
  }
  const apply = (x) => { const w = x || v; if (w.render) w.render(); else if (w.draw) w.draw(); };
  const setMesh = (w, m) => { if (w.cribMesh === m) return; w.cribMesh = m; w.setMesh(m ? { X: m.X, groups: m.groups } : null); };
  const dcache = new Map();
  st.deform = async function (a, set) { const r = app.results[a.id], key = r.sig + a.id + (set === 'max' ? 'last' : set); let d = dcache.get(key); if (!d) { d = await app.rpc('deform', { id: a.id, set: set === 'max' ? 'last' : set }); if (dcache.size > 40) dcache.delete(dcache.keys().next().value); dcache.set(key, d); } return d; };
  st.scaleOf = function (d) { if (!d || !d.max) return 0; const auto = (0.06 * st.size()) / d.max, s = D.scale; const x = s === 'auto' ? auto : s[0] === 'a' ? auto * +s.slice(1) : +s; if (s !== 'auto' && s[0] !== 'a') return x; if (x < 1) return x; const p = 10 ** Math.floor(Math.log10(x)), m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; };
  function paintField(w, sh) {
    if (!sh.f) { w.setField(null); return; }
    const q = sh.f.q || A.quantity(sh.res), u = TR.unit(q, app.units), rg = ranges.get(sh.res.id), low = !!(sh.f.low || S.result[sh.res.kind].low);
    const label = setLabel(sh.a, sh.res);
    w.setField({ kind: sh.f.kind, v: sh.f.v, vec: sh.f.vec, min: rg ? rg.lo : sh.f.min, max: rg ? rg.hi : sh.f.max, bands: D.bands, style: D.style, map: D.map, unitScale: u[1], unitOffset: u[2] || 0, unit: u[0], title: sh.res.name, sub: label, low, digits: 4, cats: sh.f.cats, clip: sh.res.kind === 'density' ? { lo: sh.res.cut, hi: 1e9 } : undefined });
    w.edges = D.edges ? 'mesh' : 'feature'; if (w.setVectors) w.setVectors(sh.f.arrows ? { p: sh.f.arrows.p, d: sh.f.arrows.d, sign: sh.f.arrows.s, style: 'double', max: sh.f.arrows.max } : null);
  }
  function setLabel(a, res) { if (!('set' in res)) return ''; const s = A.sets(a); if (res.set === 'max') return 'Largest over all'; const i = res.set === 'last' ? s.length - 1 : +res.set; return s.length > 1 || (s[i] && /mode/i.test(s[i][1])) ? (s[i] || ['', ''])[1] : ''; }
  A.setLabel = setLabel;
  function paintDeform(w, sh) { if (!sh.d || !sh.d.u) { w.setDeform(null); return; } const s = st.scaleOf(sh.d); w.setDeform({ u: sh.d.u, ui: sh.d.ui || undefined, scale: s, undeformed: D.undeformed }); }
  function place(sh, node) { const m = (app.results[sh.a.id] || {}).mesh || app.mesh(); if (!m || node == null || node < 0) return null; const s = sh.d && sh.d.u ? st.scaleOf(sh.d) : 0, i = 3 * node; return [0, 1, 2].map((k) => m.X[i + k] + (s ? s * sh.d.u[i + k] : 0)); }
  function marks() {
    const sh = shown; if (!sh || sh.kind !== 'result' || !sh.f) { v.setExtremes(null); v.setProbes([]); return; }
    const q = sh.f.q || A.quantity(sh.res), t = (x) => app.fmt(x, q), one = (w) => (w ? { p: place(sh, w.node) || [w.x, w.y, w.z], node: w.node, text: '' } : null), lo = one(sh.f.minAt), hi = one(sh.f.maxAt);
    if (lo) lo.text = 'Min ' + t(sh.f.min); if (hi) hi.text = 'Max ' + t(sh.f.max);
    v.setExtremes(D.extremes && sh.f.min !== sh.f.max ? { min: lo, max: hi } : null);
    v.setProbes((probes.get(sh.res.id) || []).map((p) => ({ p: place(sh, p.node) || p.p, node: p.node, text: t(valueAt(sh.f, p.node)) })));
  }
  /* value of a field at a node; element-node fields average what meets there */
  let cornerMap = null;
  function valueAt(f, node) {
    if (f.kind === 'node') return f.v[node];
    const m = app.results[shown.a.id].mesh; if (!cornerMap || cornerMap.m !== m) { cornerMap = { m, map: new Map() }; for (const g of m.groups) for (let i = 0; i < g.tri.length; i++) { const l = cornerMap.map.get(g.tri[i]) || []; l.push([g.corner[i], g.elem[(i / 3) | 0]]); cornerMap.map.set(g.tri[i], l); } }
    const l = cornerMap.map.get(node); if (!l) return NaN; let s = 0; for (const [c, e] of l) s += f.v[f.kind === 'elem' ? e : c]; return s / l.length;
  }
  st.valueAt = (node) => (shown && shown.f ? valueAt(shown.f, node) : NaN);
  st.shown = () => shown;

  /* ---------- picking ---------- */
  const same = (a, b) => a.part === b.part && a.kind === b.kind && a.id === b.id;
  function onPick(e) {
    const items = (e.items || []).map((i) => (i.kind === 'body' ? { part: i.part, kind: 'body', id: 0 } : i));
    if (D.probe && shown && shown.kind === 'result' && shown.f) { if (e.node != null && e.node >= 0) { const l = probes.get(shown.res.id) || []; l.push({ node: e.node, p: e.p }); probes.set(shown.res.id, l); marks(); apply(); app.emit('probes', shown.res.id); } return; }
    if (pick && pick.point) { pointPick(e, items); return; }
    if (!items.length) { if (!e.additive) picked = []; }
    else if (e.additive || (pick && items.length === 1)) { for (const i of items) { const at = picked.findIndex((p) => same(p, i)); if (picked[0] && picked[0].kind !== i.kind) picked = []; if (at >= 0) picked.splice(at, 1); else picked.push(i); } }
    else picked = items;
    v.setSelection(picked); apply(); readout(); if (pick) paintPick(); app.emit('picked', picked);
  }
  st.setPicked = (items) => { picked = items.slice(); v.setSelection(picked); apply(); readout(); if (pick) paintPick(); app.emit('picked', picked); };
  function readout() { // what the picked geometry measures
    const es = picked.map(A.entity).filter(Boolean); info.hidden = !es.length; if (!es.length) return;
    const k = picked[0].kind, F = app.fmt, name = (it) => (app.doc.parts.find((p) => p.id === it.part) || {}).name; let t;
    if (k === 'face') t = (es.length > 1 ? es.length + ' faces, ' : { plane: 'Flat face, ', cylinder: 'Round face, ', cone: 'Cone, ', sphere: 'Sphere, ', torus: 'Fillet, ' }[es[0].type] || 'Face, ') + F(es.reduce((a, e) => a + e.area, 0), 'area') + (es.length === 1 && es[0].r ? ', radius ' + F(es[0].r, 'length') : '');
    else if (k === 'edge') t = (es.length > 1 ? es.length + ' edges, ' : 'Edge, ') + F(es.reduce((a, e) => a + e.len, 0), 'length') + (es.length === 1 && es[0].r ? ', radius ' + F(es[0].r, 'length') : '');
    else if (k === 'vertex') t = es.length === 2 ? 'Distance ' + F(v3.len(v3.sub(es[0].p, es[1].p)), 'length') : es.length === 1 ? 'Corner at ' + es[0].p.map((x) => F(x, 'length', { unit: false })).join(', ') + ' ' + app.unit('length') : es.length + ' corners';
    else t = es.length > 1 ? es.length + ' bodies' : name(picked[0]) + ', ' + F(es[0].vol, 'volume');
    if (es.length === 1 && k !== 'body') t += ' on ' + name(picked[0]); info.textContent = t;
  }
  st.kind = function (k) { v.pickKind = k; for (const b of kinds.children) b.setAttribute('aria-pressed', String(b.dataset.k === k)); kindPick.replaceChildren(ui.icon(k)); if (picked.length && picked[0].kind !== k && !pick) { picked = []; v.setSelection([]); readout(); apply(); } if (D.probe) st.toggleProbe(false); };
  /* o: {label, allow:'face edge', current:scope, onDone(scope)}  or  {label, point:true, onPoint(p, item)} */
  st.pickAll = () => { const g = app.geom(), k = v.pickKind; if (!g || !KN[k] || (pick && pick.point)) return; const live = g.parts.filter((p) => !hidden.has(p.id) && !(app.doc.parts.find((q) => q.id === p.id) || {}).suppressed); st.setPicked(live.flatMap((p) => (k === 'body' ? [{ part: p.id, kind: k, id: 0 }] : (k === 'face' ? p.faces : k === 'edge' ? p.edges : p.verts).map((x) => ({ part: p.id, kind: k, id: x.id }))))); };
  /* what lies under a point of the page while something is dragged over the model. Dropping on picked geometry means all of it */
  st.dragOver = function (x, y, allow) {
    if (x == null) { v.setSelection(picked); apply(); return null; } const r = v.canvas ? v.canvas.getBoundingClientRect() : null, ok = allow.split(' '), k = ok.includes(v.pickKind) ? v.pickKind : ok[0]; if (!r || !v.pick) return null;
    const q = v.pick(x - r.left, y - r.top, k), it = q && q.items[0]; let items = it ? [{ part: it.part, kind: k, id: k === 'body' ? 0 : it.id }] : []; if (items.length && picked.some((p) => same(p, items[0]))) items = picked.slice();
    v.setSelection(items); apply(); return items.length ? items : null;
  };
  /* where a menu opened by a key should appear */
  st.at = () => { if (st.over && st.mouse) return st.mouse; const r = view.getBoundingClientRect(); return { x: r.left + r.width / 2 - 100, y: r.top + 60 }; };
  A.startPick = function (o) {
    A.stopPick(); pick = A.pick = o;
    if (o.point) { pick.was = v.pickKind; if (o.dir) st.kind('face'); }
    else {
      const allow = o.allow.split(' ').filter((k) => k !== 'node'), cur = app.scopeItems(o.current && o.current.kind !== 'all' ? o.current : null);
      if (cur.length) picked = cur; else if (picked.length && !allow.includes(picked[0].kind)) picked = [];
      const k = picked.length ? picked[0].kind : allow.includes(v.pickKind) ? v.pickKind : allow[0]; const keepSel = picked; st.kind(k); picked = keepSel; v.setSelection(picked);
      for (const b of kinds.children) b.disabled = !allow.includes(b.dataset.k);
    }
    v.mode = 'geometry'; v.setHighlight([]); apply(); paintPick(); if (innerWidth < 640) A.drawer('');
  };
  function paintPick() {
    const o = pick; pickBar.hidden = false; const kindN = { face: 'faces', edge: 'edges', vertex: 'corners', body: 'bodies' };
    if (o.point) { pickBar.replaceChildren(h('span', null, o.label), ui.button({ label: 'Cancel', kind: 'quiet', onClick: () => { A.stopPick(); refresh(); } })); return; }
    const done = () => { const cb = o.onDone, sc = picked.length ? { kind: picked[0].kind, items: picked.map((i) => [i.part, i.id]) } : null; A.stopPick(); picked = []; v.setSelection([]); readout(); cb(sc); refresh(); };
    pick.done = done;
    pickBar.replaceChildren(h('span', null, picked.length ? app.scopeText({ kind: picked[0].kind, items: picked }) + ' for ' + o.label : 'Click ' + o.allow.split(' ').map((k) => kindN[k]).filter(Boolean).join(', ') + ' for ' + o.label), picked.length ? ui.button({ label: 'Add similar', kind: 'quiet', menu: growMenu }) : null, ui.button({ label: 'Apply', kind: 'primary', disabled: !picked.length, onClick: done }), ui.button({ label: 'Cancel', kind: 'quiet', onClick: () => { A.stopPick(); picked = []; v.setSelection([]); readout(); refresh(); } }));
  }
  const growMenu = () => A.RULES.filter((r) => r[2].includes(picked[0].kind)).map(([by, label]) => ({ label, onClick: () => st.setPicked(A.grow(by, picked)) }));
  A.stopPick = function () { if (!pick) return; pick = A.pick = null; if (pickBar) pickBar.hidden = true; for (const b of kinds.children) b.disabled = false; };
  function pointPick(e, items) {
    const o = pick, it = items[0]; let p = e.p, d = null;
    if (it) { const x = A.entity(it); if (o.dir) d = A.direction(it); else if (it.kind === 'vertex') p = x.p; else if ((it.kind === 'edge' || it.kind === 'face') && x.c && (x.type === 'circle' || x.type === 'cylinder' || x.type === 'sphere')) p = x.c; }
    if (o.dir ? !d : !p) return; A.stopPick(); (o.dir ? o.onPoint(d) : o.onPoint(p.slice())); refresh();
  }
  function onProbe(e) { onPick(Object.assign({ items: [] }, e)); }
  function onContext(e) {
    if (pick) return; const it = (e.items || [])[0]; if (it && !picked.some((p) => same(p, it))) { picked = [it.kind === 'body' ? { part: it.part, kind: 'body', id: 0 } : it]; v.setSelection(picked); readout(); apply(); }
    const n = A.primary(), a = current(), kind = picked[0] && picked[0].kind, r = view.getBoundingClientRect(), items = [];
    const at = { x: e.clientX != null ? e.clientX : r.left + (e.x || 0), y: e.clientY != null ? e.clientY : r.top + (e.y || 0) }, K = A.sw.keyText;
    if (kind && a) { const fits = Object.entries(S.load).filter(([, l]) => l.on.includes(a.type) && l.fields.some((f) => f.t === 'scope' && f.k === 'scope' && f.allow.split(' ').includes(kind) && !f.d)); const often = 'fixed force pressure disp frictionless moment bolt remoteForce cylSup bearing temp convection heatFlux heatFlow heatGen radiation'.split(' '), place = (k) => (often.indexOf(k) + 99) % 99; fits.sort((p, q) => place(p[0]) - place(q[0])); items.push({ head: 'Add to ' + a.name }); for (const [k, l] of fits.slice(0, 8)) items.push({ label: l.label, icon: ui.iconFor('load', { kind: k }), hint: A.sw.known('load.' + k), onClick: () => A.addLoad(k, a.id) }); if (fits.length > 8) items.push({ label: 'All loads and supports…', icon: 'plus', key: K('addLoad'), onClick: () => ui.menu(at, A.loadItems(a)) }); items.push('-'); }
    if (kind) { items.push({ label: 'Name this selection', icon: 'named', key: K('named'), onClick: () => A.addNamed() }, { label: 'Mesh size here', icon: 'mesh', onClick: () => A.addLocal('size') }, { label: 'Coordinate system here', icon: 'coords', disabled: kind !== 'face', onClick: () => A.addCoord() }); if (kind === 'face' || kind === 'edge') items.push('-', { head: 'Also select' }, ...growMenu()); items.push('-', { label: 'Go to the part', icon: 'solid', onClick: () => A.select(picked[0].part) }, { label: 'Hide this body', icon: 'eyeOff', key: K('hide'), onClick: () => st.setHidden(picked[0].part, true) }, { label: 'Hide the others', icon: 'eyeOff', key: K('hideOthers'), onClick: () => st.hideOthers() }); }
    if (hidden.size) items.push({ label: 'Show all bodies', icon: 'eye', key: K('showAll'), onClick: st.showAll }); if (kind) items.push('-');
    items.push({ label: 'Pick…', icon: v.pickKind in KN ? v.pickKind : 'pick', desc: KN[v.pickKind] + ' now', onClick: () => ui.menu(at, [...kindItems(), '-', { label: 'Everything of this kind', key: K('selectAll'), onClick: () => st.pickAll() }]) }, { label: 'Look…', icon: 'view', onClick: () => ui.menu(at, viewItems()) }, { label: 'Fit', icon: 'fit', key: K('fit'), onClick: st.fit });
    if (a) items.push('-', { label: 'Solve ' + a.name, icon: 'play', key: K('solve'), disabled: !!app.job, onClick: () => A.solve(a.id) }); void n;
    ui.menu(at, items);
  }
  st.escape = () => { if (pick) { A.stopPick(); picked = []; v.setSelection([]); readout(); refresh(); } else if (D.probe) st.toggleProbe(false); else st.setPicked([]); };
  addEventListener('keydown', (e) => { if (pick && pick.done && e.key === 'Enter' && picked.length && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) { e.preventDefault(); pick.done(); } });

  /* ---------- view tools ---------- */
  st.fit = () => { v.fit(true); if (second) second.v.fit(); }; st.view = (d) => { v.view(d); if (second) second.v.view(d); };
  st.fitPicked = (items) => { items = items && items.length ? items : picked.length ? picked : (() => { const n = A.primary(); return n && n.group === 'part' ? [{ part: n.id, kind: 'body', id: 0 }] : null; })(); if (items) v.fit(true, items); else st.fit(); };
  st.normalTo = () => { const it = picked[0], n = it && (surfaceNormal(it) || (it.kind === 'edge' && A.direction(it))); if (!n) { app.say('Pick a face first.'); return; } if (v.lookFrom) v.lookFrom(n, Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1]); };
  st.back = () => { // from a view still in motion, back to the last one that was rested on
    clearTimeout(settled); const near = (p, q) => p && [...p.R, ...p.t, p.h].every((x, i) => Math.abs(x - [...q.R, ...q.t, q.h][i]) < 1e-3 * (1 + Math.abs(x))), now = v.getCamera(); if (near(trail[trail.length - 1], now)) trail.pop(); const c = trail.pop(); if (!c) return; going = true; v.setCamera(c, true);
  };
  st.hidden = () => [...hidden]; st.hasSection = () => !!section;
  st.hideNow = () => { if (!picked.length && st.over && st.hot) st.setHidden(st.hot, !hidden.has(st.hot)); else st.hidePicked(); };
  st.showLast = () => { const l = [...hidden].pop(); if (l) st.setHidden(l, false); };
  st.hideOthers = (keep) => { const n = A.primary(), ids = new Set(keep || (picked.length ? picked.map((p) => p.part) : n && n.group === 'part' ? [n.id] : st.over && st.hot ? [st.hot] : [])); if (!ids.size) { app.say('Pick a body to keep first.'); return; } hidden.clear(); for (const p of app.doc.parts) if (!ids.has(p.id)) hidden.add(p.id); parts(); refresh(); app.emit('hidden', hidden); };
  st.scaleMenu = () => { const b = resultTools.hidden ? null : scaleS; if (b && b.offsetWidth) { b.focus(); try { b.showPicker(); } catch (e) { /* older browsers: the focus ring shows where it is */ } } else ui.menu(st.at(), displayMenu().slice(4, 9)); };
  st.hidePicked = () => { const ids = new Set(picked.map((p) => p.part)); const n = A.primary(); if (!ids.size && n && n.group === 'part') { if (hidden.has(n.id)) hidden.delete(n.id); else hidden.add(n.id); } if (!ids.size && !(n && n.group === 'part')) { app.say('Pick a body to hide first.'); return; } for (const id of ids) hidden.add(id); picked = []; readout(); parts(); refresh(); app.emit('hidden', hidden); };
  st.showAll = () => { hidden.clear(); parts(); refresh(); app.emit('hidden', hidden); }; st.isHidden = (id) => hidden.has(id); st.setHidden = (id, on) => { if (on) hidden.add(id); else hidden.delete(id); parts(); refresh(); app.emit('hidden', hidden); };
  st.toggleProbe = (on) => { D.probe = on == null ? !D.probe : on; probeB.setAttribute('aria-pressed', String(D.probe)); v.probeMode = D.probe; };
  st.toggleExtremes = () => { D.extremes = !D.extremes; extB.setAttribute('aria-pressed', String(D.extremes)); keep(); marks(); apply(); };
  st.setRange = (id, r) => { if (r) ranges.set(id, r); else ranges.delete(id); if (shown && shown.res && shown.res.id === id) { paintField(v, shown); apply(); } };
  st.clearProbes = (id) => { probes.delete(id); marks(); apply(); app.emit('probes', id); };
  st.wake = () => { if (v.resize) v.resize(); refresh(); };
  st.play = async function (on) {
    playing = on == null ? !playing : on; playB.replaceChildren(ui.icon(playing ? 'pause' : 'play')); 
    if (!playing) { v.stop(); return; }
    if (!shown || shown.kind !== 'result' || !shown.d) { playing = false; playB.replaceChildren(ui.icon('play')); return; }
    const a = shown.a, r = app.results[a.id], many = ['transient', 'explicit', 'static'].includes(a.type) && r.sets.length > 2;
    if (!many) { v.play({ fps: 30, kind: 'sine' }); return; }
    const pickN = Math.min(r.sets.length, 40), my = shown, frames = [];
    for (let i = 0; i < pickN; i++) { const s = Math.round((i * (r.sets.length - 1)) / (pickN - 1)), d = await st.deform(a, s), f = my.f && my.res ? await A.field({ ...my.res, set: s }, a) : null; if (shown !== my || !playing) return; frames.push({ u: d.u, v: f && f.v, label: (A.sets(a)[s] || ['', ''])[1] }); }
    v.play({ fps: 12, kind: 'sets', frames });
  };
  st.image = (o) => v.toImage(o || { w: 1600, h: 1000 });
  st.save = async () => { try { const u = await v.toImage({ w: 1920, h: 1200 }); if (!u) TR.fail('The view isn’t ready for a picture yet.'); const b = await (await fetch(u)).blob(); await app.save(app.doc.name.replace(/[^\w-]+/g, '-') + '.png', b); } catch (e) { app.error(e); } };

  /* ---------- cutting plane ---------- */
  st.section = function (on) {
    if (!on) { section = null; sectionBar.hidden = true; v.setSection(null); if (v.setCap) v.setCap(null); apply(); return; }
    section = { axis: 0, t: 0.5, flip: false }; const slide = h('input', { type: 'range', min: 0, max: 1, step: 0.005, value: 0.5, style: 'width:150px;accent-color:var(--accent)', 'aria-label': 'Plane position', on: { input: () => { section.at = null; section.t = +slide.value; cut(); }, change: () => capSection() } }), pos = h('span', { class: 'tight muted', style: 'width:74px' }); section.pos = pos;
    sectionBar.replaceChildren(h('span', null, 'Cut'), ui.segmented({ label: 'Plane', options: [['0', 'X'], ['1', 'Y'], ['2', 'Z']], value: '0', onChange: (x) => { section.at = null; section.axis = +x; cut(); capSection(); } }), slide, pos, ui.button({ label: 'Flip', kind: 'quiet', onClick: () => { section.flip = !section.flip; cut(); capSection(); } }), ui.button({ icon: 'close', kind: 'quiet', title: 'Remove the cut', onClick: () => st.section(false) })); sectionBar.hidden = false; cut(); capSection();
  };
  function plane() { const g = app.geom(), b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (const p of g.parts) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], p.bbox[k]); b[k + 3] = Math.max(b[k + 3], p.bbox[k + 3]); } const o = [0, 1, 2].map((k) => (b[k] + b[k + 3]) / 2), k = section.axis; o[k] = section.at != null ? section.at : b[k] + (b[k + 3] - b[k]) * (0.002 + 0.996 * section.t); const n = [0, 0, 0]; n[k] = 1; return { o, n, flip: section.flip }; }
  function cut() { if (!section || !app.geom()) return; const p = plane(); section.pos.textContent = app.fmt(p.o[section.axis], 'length'); v.setSection([p]); if (v.setCap) v.setCap(null); apply(); }
  async function capSection() { if (!section || !shown || shown.kind !== 'result' || !shown.res || !v.setCap) return; const my = shown, p = plane(); try { const c = await app.rpc('slice', { id: my.a.id, res: my.res, plane: p, scale: my.d ? st.scaleOf(my.d) : 0 }); if (section && shown === my) { v.setCap(c); apply(); } } catch (e) { /* the cut still shows, just without values on it */ } }

  /* ---------- two results side by side ---------- */
  function askCompare() { const opts = []; for (const a of app.doc.analyses) if (app.results[a.id]) for (const r of a.results) if (!S.result[r.kind].chart && !S.result[r.kind].probe && !r.off) opts.push([r.id, a.name + ': ' + r.name]); if (!opts.length) return; let pickd = opts[opts.length - 1][0]; ui.dialog({ title: 'Compare two results', body: h('div', { class: 'fields', style: 'padding:0' }, h('p', { class: 'muted' }, 'The second result appears beside the one you are looking at. The two views turn together.'), ui.select({ options: opts, value: pickd, label: 'Second result', onChange: (x) => { pickd = x; } })), actions: [{ label: 'Cancel' }, { label: 'Compare', kind: 'primary', onClick: () => { st.compare(pickd); } }] }); }
  st.compare = async function (id) {
    if (second) { second.el.remove(); if (second.off) second.off(); if (second.v.dispose) second.v.dispose(); second = null; halves.classList.remove('two'); if (v.resize) v.resize(); apply(); if (!id) return; }
    const n = id && A.node(id); if (!n) return;
    const canvas = h('canvas', { tabIndex: 0, 'aria-label': 'Second result' }), ov = h('div', { class: 'over' }), el = h('div', { class: 'view' }, canvas, ov, h('div', { style: 'position:absolute;right:8px;top:8px' }, ui.button({ icon: 'close', title: 'Stop comparing', onClick: () => st.compare(null) }))); halves.append(el); halves.classList.add('two');
    const w = makeViewer(canvas, ov); w.setTheme(app.viewerTheme()); second = { v: w, el }; if (v.resize) v.resize(); if (w.resize) w.resize();
    try { const a = n.analysis, f = await A.field(n.obj, a), d = S.analysis[a.type].phys === 'heat' ? null : await st.deform(a, n.obj.set), sh = { kind: 'result', res: n.obj, a, f, d }; setMesh(w, app.results[a.id].mesh || app.mesh()); w.mode = 'result'; paintField(w, sh); paintDeform(w, sh); await new Promise((r) => setTimeout(r, 60)); v.fit(false); link(v, w); } catch (e) { app.error(e); st.compare(null); }
  };
  function link(a, b) { const get = (x) => (x.getCamera ? x.getCamera() : x.camera), set = (x, c) => (x.setCamera ? x.setCamera(c) : null); if (!a.setCamera) return; let busy = false; const tie = (p, q) => p.on('viewchange', () => { if (busy || !second) return; busy = true; set(q, get(p)); apply(q); busy = false; }); set(b, get(a)); tie(a, b); tie(b, a); }

  function startCard() {
    const F = () => A.files;
    startBox.append(h('div', null, h('h2', null, 'Start with some geometry'), h('p', { class: 'muted' }, 'Drop a STEP, STL, mesh or project file anywhere, or begin with a shape whose sizes you can change later.'), h('div', { class: 'row' }, ui.button({ label: 'Open a file', kind: 'primary', onClick: () => F().open() }), ui.button({ label: 'Add a shape', onClick: () => F().shapes() }), ui.button({ label: 'Examples', onClick: () => F().examples() })), h('p', { class: 'muted', style: 'margin-top:14px' }, 'Have a model in another package? ', h('button', { type: 'button', class: 'link', on: { click: () => A.sw.bring() } }, 'Bring your work'), '. New here? ', h('button', { type: 'button', class: 'link', on: { click: () => A.sw.guide.start() } }, 'Solve a first part'), '.')));
  }
})();
