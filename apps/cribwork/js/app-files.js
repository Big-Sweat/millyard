/* Opening, importing, saving, exporting, and the start choices. A.files */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = (TR.analyze = TR.analyze || {}), F = (A.files = {});
  const safe = (s) => (s || 'project').trim().replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '') || 'project';

  /* ---------- project files: written and read by io.js in the worker, so every part of Cribwork shares one format ---------- */
  F.text = () => app.rpc('call', { doc: null, fn: 'io.saveProject', args: [app.doc, app.assets] });
  F.save = async () => { try { if (await app.save(safe(app.doc.name) + '.cribwork', await F.text())) app.say('Project saved.', 'ok'); } catch (e) { app.error(e); } };
  F.fresh = async () => { if (app.doc.parts.length && !(await ui.confirm('This closes “' + app.doc.name + '”. Save it first if you want to keep it.', { title: 'Start a new project?', ok: 'New project' }))) return; const units = A.sw.cfg.units || app.doc.units; const d = S.newDoc('Untitled'); d.units = units; app.load(d); A.select('g:geometry'); };

  /* ---------- opening ---------- */
  F.ACCEPT = '.cribwork,.trestle,.json,.step,.stp,.p21,.iges,.igs,.brep,.brp,.stl,.obj,.3mf,.ply,.inp,.cdb,.mac,.ans,.txt,.dat,.k,.key,.dyn,.msh,.unv,.bdf,.nas,.fem,.vtk,.vtu';
  F.open = () => { const i = h('input', { type: 'file', multiple: true, accept: F.ACCEPT, style: 'display:none', on: { change: () => { F.take([...i.files]); i.remove(); }, cancel: () => i.remove() } }); document.body.append(i); i.click(); };
  F.take = async function (list) { for (const f of list) try { await F.read(f.name, await f.arrayBuffer()); } catch (e) { app.error(e); } };
  F.read = async function (name, bytes) {
    const ext = (/\.(\w+)$/.exec(name) || ['', ''])[1].toLowerCase();
    let unit = null;
    if (['stl', 'obj', 'ply'].includes(ext)) { // these files hold bare numbers
      unit = app.pref('fileUnit') || 'mm'; const ok = await new Promise((res) => { let go = false; ui.dialog({ title: name, body: h('div', { class: 'fields', style: 'padding:0' }, h('p', { class: 'muted' }, 'This kind of file doesn’t say what its numbers mean.'), h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Sizes are in'), ui.select({ label: 'Sizes are in', options: [['mm', 'millimeters'], ['cm', 'centimeters'], ['m', 'meters'], ['in', 'inches'], ['ft', 'feet']], value: unit, onChange: (v) => { unit = v; } }))), actions: [{ label: 'Cancel' }, { label: 'Open', kind: 'primary', onClick: () => { go = true; } }], onClose: () => res(go) }); }); if (!ok) return; app.pref('fileUnit', unit);
    }
    const u8 = new Uint8Array(bytes), wait = ui.dialog({ title: 'Reading ' + name, body: h('p', { class: 'muted' }, ext === 'step' || ext === 'stp' || ext === 'iges' || ext === 'igs' ? 'The CAD reader loads the first time you open a CAD file, so this one takes a little longer.' : 'One moment.'), actions: [{ label: 'Stop', onClick: () => job.cancel() }] });
    const job = app.rpc('import', { doc: null, name, bytes: u8, opts: unit ? { unit } : {} }); let r;
    try { r = await job; } finally { wait.close(); }
    const shown = r.issues && r.issues.length ? { ...r, warnings: [], notes: [] } : r; // the list below says it better than a passing message
    F.accept(name, shown); A.sw.arrived(name, r);
  };
  /* r: { doc?, assets?, parts?, mesh?, warnings? } as io.js returns it */
  F.accept = function (name, r) {
    const stem = name.replace(/\.\w+$/, ''), notes = r.warnings || r.notes || [];
    if (r.doc) { app.load(r.doc, { assets: r.assets || {}, name: r.doc.name && r.doc.name !== 'Untitled' ? r.doc.name : stem }); A.select(app.doc.analyses[0] ? app.doc.analyses[0].id : 'g:geometry'); }
    else {
      const key = r.key || TR.uid('f'); if (r.assets) for (const k in r.assets) app.addAsset(k, r.assets[k]); else app.addAsset(key, r.asset || r);
      const made = [], empty = !app.doc.parts.length;
      app.edit('Import ' + name, (d) => { for (const p of r.parts || [{ body: 0, name: stem, kind: r.kind || 'solid' }]) { const src = p.src || { type: r.type || p.type || 'file', asset: p.asset || key, body: p.body == null ? 0 : p.body }, mat = d.materials.some((m) => m.id === p.mat) ? p.mat : d.materials[0].id, o = S.newPart(p.kind || 'solid', src, { name: A.uniq(p.name || stem, d.parts), mat }); if (p.thick) o.thick = p.thick; d.parts.push(o); made.push(o.id); } if (r.materials) for (const m of r.materials) if (!d.materials.some((x) => x.id === m.id)) d.materials.push(m); if (empty && d.name === 'Untitled') d.name = stem; });
      A.select(made.length > 1 ? 'g:geometry' : made[0]); app.build().then(() => A.stage && A.stage.fit(), () => {});
      if (made.length > 1) app.say(made.length + ' parts opened. Find the contacts between them next.', 'info', { action: 'Find contacts', onAction: () => A.findContacts(), time: 9000 }); else app.say('Opened ' + stem + '.', 'ok');
    }
    if (notes.length) app.say(notes[0] + (notes.length > 1 ? ' (' + (notes.length - 1) + ' more in Messages)' : '')); for (const n of notes.slice(1)) app.emit('say', { text: n, level: 'info' });
  };

  /* ---------- examples and shapes ---------- */
  F.example = function (ex, quiet) { const made = ex.make(); if (A.sw.cfg.units) made.units = A.sw.cfg.units; app.load(made); const a = app.doc.analyses[app.doc.analyses.length > 1 && ['buckling', 'thermal'].includes(ex.kind) ? (ex.kind === 'buckling' ? 1 : 0) : 0]; A.select(a.id); app.exampleId = ex.id; app.build().then(() => { if (quiet || ex.quick) A.solve(a.id, quiet).then(() => { if (quiet) setTimeout(() => A.stage.fit(), 400); }); else app.say('Ready to solve.', 'info', { action: 'Solve', onAction: () => A.solve(a.id), time: 8000 }); }, app.error); };
  F.examples = () => { const d = ui.dialog({ title: 'Examples', wide: true, body: h('div', { class: 'cards' }, TR.examples.map((ex) => h('button', { type: 'button', on: { click: async () => { d.close(); F.example(ex); } } }, h('b', null, ui.icon(ex.kind), ex.name), h('span', null, ex.text), h('span', { class: 'faint' }, (S.analysis[ex.kind] || { label: 'Contact and preload' }).label)))) }); };
  F.shapes = () => { const g = { solid: 'Solids', surface: 'Thin sheets', line: 'Beams and frames' }; const d = ui.dialog({ title: 'Add a shape', wide: true, body: Object.entries(g).flatMap(([k, t]) => [h('h3', { style: 'margin:' + (k === 'solid' ? '0' : '18px') + ' 0 8px' }, t), h('div', { class: 'cards', style: 'grid-template-columns:repeat(auto-fill,minmax(170px,1fr))' }, Object.entries(S.shape).filter(([, s]) => s.kind === k).map(([id, s]) => h('button', { type: 'button', on: { click: () => { d.close(); A.addShape(id); app.build().then(() => A.stage.fit(), () => {}); } } }, h('b', null, h('span', { html: PICTURES[id] || '' }), s.label), h('span', null, app.low(s.fields.slice(0, 4).map((f) => app.low(f.label)).join(', '))))))]) }); };
  /* small drawings of the shapes, 40 x 30 */
  const pic = (d) => '<svg viewBox="0 0 40 30" style="width:40px;height:30px;display:block" fill="none" stroke="var(--ink2)" stroke-width="1.3" stroke-linejoin="round"><path d="' + d + '"/></svg>';
  const PICTURES = { box: pic('M4 12l22-6 10 5v10L14 27 4 22zM4 12l10 5 22-6M14 17v10'), cyl: pic('M10 8a10 4 0 0020 0 10 4 0 00-20 0v14a10 4 0 0020 0V8'), tube: pic('M9 8a11 4.5 0 0022 0 11 4.5 0 00-22 0v14a11 4.5 0 0022 0V8M15 8a5 2 0 0010 0 5 2 0 00-10 0'), sphere: pic('M20 4a11 11 0 100 22 11 11 0 000-22M9 15a11 4 0 0022 0'), cone: pic('M8 23a12 4 0 0024 0L25 7a5 2 0 00-10 0zM15 7a5 2 0 0010 0'), plateHole: pic('M3 14l20-9 14 7-20 10zM3 14v3l14 8v-3M17 25l20-10v-3M16 13a4.5 2 0 009 0 4.5 2 0 00-9 0'), bracket: pic('M8 4l4-2 0 16 20-7v4L12 23l-4-2zM8 4v17M12 18l-4 3M22 15.500a2 1 0 004-1'), ibeam: pic('M6 5h10v3h-3v14h3v3H6v-3h3V8H6zM16 5l18-3v3l-18 3M16 22l18-3v3l-18 3M13 9l18-3'), channel: pic('M6 5h12v3H9v14h9v3H6zM18 5l16-3v3L18 8M18 22l16-3v3l-16 3'), vessel: pic('M11 10a9 7 0 0118 0v10a9 7 0 01-18 0zM11 10a9 3 0 0018 0M11 20a9 3 0 0018 0'), bolt: pic('M13 4h14v6H13zM16 10h8v16h-8zM18 4v6M22 4v6M16 14l8 2M16 18l8 2M16 22l8 2'), flange: pic('M6 14a14 7 0 0028 0 14 7 0 00-28 0v4a14 7 0 0028 0v-4M15 14a5 2.5 0 0010 0 5 2.5 0 00-10 0M10 13v.1M30 13v.1M20 9v.1M20 19v.1'), disk: pic('M5 13a15 7 0 0030 0 15 7 0 00-30 0v4a15 7 0 0030 0v-4M17 13a3 1.5 0 006 0 3 1.5 0 00-6 0'), fin: pic('M4 22h32v4H4zM5 22V6h3v16M12 22V6h3v16M19 22V6h3v16M26 22V6h3v16M33 22V6h3v16'), extrude: pic('M5 24V8l6-3h8v8h10v11zM5 24l5-3h24M29 24l5-3V10H19'), revolve: pic('M9 22a11 4 0 0022 0v-4a11 4 0 01-7 3V8a4 1.5 0 00-8 0v13a11 4 0 01-7-3zM16 8a4 1.5 0 008 0'), sheet: pic('M3 17l18-10 16 6-18 11z'), sheetProfile: pic('M4 20l6-12h14l2 5h10l-6 11z'), shellCyl: pic('M10 7a10 4 0 0020 0 10 4 0 00-20 0v16a10 4 0 0020 0V7'), beamLine: pic('M5 23L35 7M5 23m-2 0a2 2 0 104 0 2 2 0 10-4 0M35 7m-2 0a2 2 0 104 0 2 2 0 10-4 0'), frame: pic('M6 26V10l14-6 14 6v16M6 10h28') };

  /* ---------- exporting ---------- */
  F.exportResult = async (aid, res) => { try { const t = await app.rpc('export', { what: 'csv', id: aid, res }); await app.save(safe(res.name) + '.csv', t); } catch (e) { app.error(e); } };
  F.exportMenu = function (aid) {
    const solved = app.doc.analyses.filter((a) => app.results[a.id]), run = (what, ext, id, res) => async () => { try { const t = await app.rpc('export', { what, id, res }); await app.save(safe(app.doc.name) + ext, t); } catch (e) { app.error(e); } }; const id = aid || (solved[0] && solved[0].id);
    const rows = [['Mesh and results for ParaView (.vtu)', 'Every field of the chosen analysis, SI units', run('vtk', '.vtu', id), !id], ['Results summary (.csv)', 'Key numbers as a table', async () => { const s = await app.rpc('summary', { id }); app.save(safe(app.doc.name) + '-summary.csv', 'Quantity,Value,Unit\r\n' + s.items.map((i) => i.label + ',' + TR.toShown(i.v, i.q, app.units) + ',' + app.unit(i.q)).join('\r\n')); }, !id], ['Surface as STL', 'For printing or other tools', run('stl', '.stl')], ['Abaqus input (.inp)', 'Mesh, materials, supports and loads', run('inp', '.inp')], ['Nastran bulk data (.bdf)', 'Mesh, materials, supports and loads', run('bdf', '.bdf', id)], ['Command deck (.dat)', 'The whole project in the older typed-command form', run('apdl', '.dat', id)], ['Keyword deck (.k)', 'For crash and impact solvers', run('k', '.k', id)], ['Project file (.trestle)', 'Everything, to open again later', F.save]];
    const pickA = solved.length > 1 ? h('div', { style: 'margin-bottom:12px' }, ui.select({ label: 'Analysis', options: solved.map((a) => [a.id, a.name]), value: id, onChange: (v) => { d.close(); F.exportMenu(v); } })) : null;
    const d = ui.dialog({ title: 'Export', body: [pickA, h('div', { class: 'cards', style: 'grid-template-columns:1fr' }, rows.filter(([t]) => !(app.worker && app.worker.decks && ((/^Command deck/.test(t) && !app.worker.decks.apdl) || (/^Keyword deck/.test(t) && !app.worker.decks.k)))).map(([t, s, fn, off]) => h('button', { type: 'button', disabled: !!off, style: off ? 'opacity:.5;cursor:default' : null, on: { click: () => { d.close(); fn(); } } }, h('b', null, t), h('span', null, off ? 'Solve something first.' : s))))] });
  };
})();
