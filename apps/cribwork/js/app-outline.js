/* The project outline: working order from top to bottom, one state mark per item, Add menus that only offer what fits. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze;

  /* state marks differ in shape as well as colour */
  const mk = (c, body) => '<svg viewBox="0 0 15 15" style="color:var(--' + c + ')">' + body + '</svg>';
  const MARKS = {
    none: [mk('line2', '<circle cx="7.5" cy="7.5" r="2" fill="currentColor"/>'), ''],
    ready: [mk('ink3', '<circle cx="7.5" cy="7.5" r="3.4" fill="currentColor"/>'), 'Ready'],
    needs: [mk('accent', '<circle cx="7.5" cy="7.5" r="5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2.2"/>'), 'Needs input'],
    stale: [mk('warn', '<circle cx="7.5" cy="7.5" r="5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7.5 2.5a5 5 0 010 10z" fill="currentColor"/>'), 'Out of date'],
    solved: [mk('ok', '<circle cx="7.5" cy="7.5" r="6" fill="currentColor"/><path d="M4.6 7.7l2.1 2.1 3.8-4.3" fill="none" stroke="var(--panel)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'), 'Solved'],
    failed: [mk('bad', '<path d="M7.5 1L14 7.5 7.5 14 1 7.5z" fill="currentColor"/><path d="M5.5 5.5l4 4M9.5 5.5l-4 4" stroke="var(--panel)" stroke-width="1.6" stroke-linecap="round"/>'), 'Failed'],
    solving: [mk('busy', '<circle cx="7.5" cy="7.5" r="5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="20 12"/>'), 'Working'],
    off: [mk('ink3', '<path d="M4 7.5h7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'), 'Off']
  };
  A.markEl = (m, why) => { const e = h('span', { class: 'mk ' + m, html: MARKS[m][0], title: [MARKS[m][1], ...(why || [])].filter(Boolean).join('. ').replace(/\.\./g, '.') }); if (MARKS[m][1]) { e.setAttribute('role', 'img'); e.setAttribute('aria-label', MARKS[m][1]); } return e; };

  /* ---------- what can be added where ---------- */
  const byGroup = (defs, type, fn) => { const groups = {}; for (const k in defs) if (!type || defs[k].on.includes(type)) (groups[defs[k].group] = groups[defs[k].group] || []).push({ label: defs[k].label, icon: fn.icon(k), hint: A.sw.known(fn.g + '.' + k), title: A.sw.known(fn.g + '.' + k) ? A.sw.knownText(fn.g + '.' + k) : null, onClick: () => fn.add(k) }); return Object.entries(groups).flatMap(([g, l]) => [{ head: g }, ...l]); };
  A.loadItems = (a) => byGroup(S.load, a.type, { g: 'load', icon: (k) => ui.iconFor('load', { kind: k }), add: (k) => A.addLoad(k, a.id) });
  A.resultItems = (a) => byGroup(S.result, a.type, { g: 'result', icon: (k) => ui.iconFor('result', { kind: k }), add: (k) => A.addResult(k, a.id) });
  A.analysisItems = () => ['struct', 'heat'].flatMap((p) => [{ head: p === 'heat' ? 'Heat' : 'Structural' }, ...Object.entries(S.analysis).filter(([, d]) => d.phys === p).map(([k, d]) => ({ label: d.label, icon: k, hint: A.sw.known('analysis.' + k), onClick: () => A.addAnalysis(k) }))]);
  const conItems = () => [{ label: 'Find contacts automatically', icon: 'search', hint: A.sw.known('act.contacts'), disabled: app.doc.parts.filter((p) => !p.suppressed).length < 2, onClick: () => A.findContacts() }, '-', ...Object.entries(S.connection).map(([k, d]) => ({ label: d.label, icon: k, hint: A.sw.known('connection.' + k), onClick: () => A.addConnection(k) }))];
  const meshItems = () => Object.entries(S.meshLocal).map(([k, d]) => ({ label: d.label, icon: 'mesh', hint: A.sw.known('meshLocal.' + k), onClick: () => A.addLocal(k) }));
  A.addItems = function (n) {
    if (!n) return A.analysisItems();
    if (n.id === 'g:geometry' || n.group === 'part') return [{ label: 'Open a file…', icon: 'open', onClick: () => A.files.open() }, '-', { head: 'Shapes' }, ...Object.entries(S.shape).map(([k, d]) => ({ label: d.label, icon: d.kind, onClick: () => A.addShape(k) }))];
    if (n.id === 'g:coords' || n.group === 'coord') return [{ label: 'Coordinate system', icon: 'coords', desc: 'At the picked face when one is selected', onClick: () => A.addCoord() }];
    if (n.id === 'g:materials' || n.group === 'material') return [{ label: 'From the library…', icon: 'materials', onClick: () => A.library() }, { label: 'New material', icon: 'plus', onClick: () => A.addMaterial() }];
    if (n.id === 'g:connections' || n.group === 'connection') return conItems();
    if (n.id === 'g:mesh' || n.group === 'meshLocal') return meshItems();
    if (n.id === 'g:named' || n.group === 'named') return [{ label: 'Named selection', icon: 'named', onClick: () => A.addNamed() }];
    if (n.group === 'solution' || n.group === 'result') return A.resultItems(n.analysis);
    if (n.analysis) return A.loadItems(n.analysis);
    return A.analysisItems();
  };
  const ADD_TITLE = { 'g:geometry': 'Add a part', 'g:coords': 'Add a coordinate system', 'g:materials': 'Add a material', 'g:connections': 'Add a connection', 'g:mesh': 'Add a mesh control', 'g:named': 'Add a named selection' };

  A.rowMenu = function (n) {
    const ids = A.sel.includes(n.id) ? A.sel : [n.id], many = ids.length > 1, o = n.obj, a = n.analysis, out = [];
    if (n.group === 'group') { out.push(...A.addItems(n)); if (n.id === 'g:mesh') out.unshift({ label: 'Mesh now', icon: 'play', onClick: () => A.mesh() }, '-'); return out; }
    if (n.group === 'analysis' || n.group === 'settings' || n.group === 'solution') {
      out.push({ label: 'Solve', icon: 'play', key: A.sw.keyText('solve'), disabled: !!app.job, onClick: () => A.solve(a.id) });
      if (n.group === 'solution') { out.push({ label: 'Clear the results', icon: 'close', disabled: !app.results[a.id], onClick: () => app.clearResults(a.id) }, '-', ...A.resultItems(a)); return out; }
      out.push('-', { label: 'Add a load or support', icon: 'plus', onClick: () => ui.menu(rowEl(n.id) || tree, A.loadItems(a)) }, { label: 'Add a result', icon: 'plus', onClick: () => ui.menu(rowEl(n.id) || tree, A.resultItems(a)) });
      if (A.canPaste()) out.push({ label: 'Paste what was copied', icon: 'copy', key: A.sw.keyText('paste'), onClick: () => A.paste(a.id) });
      const from = S.analysis[a.type].from || [], srcs = app.doc.analyses.filter((x) => x !== a && from.includes(x.type)); if (srcs.length) out.push('-', { head: S.analysis[a.type].fromLabel || 'Temperatures from' }, { label: 'Nothing', checked: !a.from, onClick: () => A.link(a.id, null) }, ...srcs.map((x) => ({ label: x.name, checked: a.from === x.id, onClick: () => A.link(a.id, x.id) })));
      if (n.group === 'settings') return out; out.push('-');
    }
    if (n.group === 'part') { out.push({ label: 'Zoom to it', icon: 'fit', onClick: () => A.stage.fitPicked([{ part: n.id, kind: 'body', id: 0 }]) }, { label: 'Hide the others', icon: 'eyeOff', key: A.sw.keyText('hideOthers'), onClick: () => A.stage.hideOthers(ids) }, ...(A.stage.hidden().length ? [{ label: 'Show all bodies', icon: 'eye', key: A.sw.keyText('showAll'), onClick: A.stage.showAll }] : []), { label: A.stage.isHidden(n.id) ? 'Show' : 'Hide', icon: A.stage.isHidden(n.id) ? 'eye' : 'eyeOff', onClick: () => A.stage.setHidden(n.id, !A.stage.isHidden(n.id)) }); const ms = app.doc.materials; if (ms.length > 1) out.push('-', { head: 'Material' }, ...ms.map((m) => ({ label: m.name, checked: o.mat === m.id, onClick: () => app.edit('Change material', (d) => { for (const id of ids) { const p = d.parts.find((q) => q.id === id); if (p) p.mat = m.id; } }) })), '-'); }
    if (n.group === 'load' || n.group === 'result') { const to = app.doc.analyses.filter((x) => x !== a && S[n.group][o.kind].on.includes(x.type)); if (to.length) out.push({ head: 'Copy to' }, ...to.map((x) => ({ label: x.name, icon: x.type, onClick: () => A.move(ids, x.id, null, true) })), '-'); }
    if (n.group === 'result' && S.result[o.kind].on && !S.result[o.kind].probe && !S.result[o.kind].chart && app.results[a.id]) out.push({ label: 'Compare beside the current view', icon: 'compare', onClick: () => A.stage.compare(n.id) }, { label: 'Export values…', icon: 'download', onClick: () => A.files.exportResult(a.id, o) }, '-');
    if (!many) out.push({ label: 'Rename', icon: 'edit', key: A.sw.keyText('rename'), onClick: () => A.beginRename(n.id) });
    out.push({ label: 'Duplicate', icon: 'copy', key: A.sw.keyText('duplicate'), onClick: () => A.duplicate(ids) });
    if (n.group === 'load' || n.group === 'result') out.push({ label: 'Copy', icon: 'copy', key: A.sw.keyText('copy'), onClick: () => { if (!A.sel.includes(n.id)) A.select(n.id); A.copy(); } });
    /* the row is also a place to insert more of the same */
    out.push({ label: { load: 'Add another load or support', result: 'Add another result', connection: 'Add another connection', meshLocal: 'Add another mesh control', part: 'Add another part', coord: 'Add coordinate system', material: 'Add another material', named: 'Add another named selection' }[n.group] || 'Add', icon: 'plus', onClick: () => ui.menu(rowEl(n.id) || tree, A.addItems(n)) });
    if (n.group === 'part' && ids.length === 1 && !o.suppressed && TR.quickUi && TR.quickUi.open && o.kind === 'solid') out.push({ label: 'Open in Quick', icon: 'geometry', onClick: () => TR.quickUi.open(o.id) });
    if (A.can(n, 'off')) { const off = o.off || o.suppressed; out.push({ label: n.group === 'part' ? (off ? 'Put back in the model' : 'Leave out of the model') : off ? 'Turn on' : 'Turn off', icon: 'off', onClick: () => A.toggleOff(ids) }); }
    out.push('-', { label: many ? 'Delete ' + ids.length + ' items' : 'Delete', icon: 'trash', key: A.sw.keyText('remove'), danger: true, disabled: !A.can(n, 'delete'), onClick: () => A.remove(ids) });
    return out;
  };
  A.link = (id, from) => app.edit(from ? 'Link analysis' : 'Unlink analysis', (d) => { d.analyses.find((x) => x.id === id).from = from; });

  /* the entry in the table of familiar names for an outline row */
  const knownId = (n) => (n.group === 'group' ? n.id : n.group === 'analysis' ? 'analysis.' + n.obj.type : n.obj && n.obj.kind ? n.group + '.' + n.obj.kind : '');

  /* ---------- drawing ---------- */
  let tree, rows = [], editing = null, anchor = null;
  const rowEl = (id) => tree && [...tree.children].find((r) => r.dataset.id === id);
  A.outlinePane = function () {
    tree = h('div', { class: 'tree', role: 'tree', tabIndex: 0, 'aria-label': 'Project outline', 'aria-multiselectable': 'true' });
    const add = ui.button({ label: 'Add', icon: 'plus', kind: 'quiet', title: 'Add what fits the selected item', menu: () => { const n = A.primary(), items = A.addItems(n); return n && n.group !== 'group' || !n ? [...items, '-', { head: 'New analysis' }, ...A.analysisItems().filter((x) => !x.head)] : [...items, '-', { head: 'New analysis' }, ...A.analysisItems().filter((x) => !x.head)]; } });
    const pane = ui.panel({ title: 'Outline', actions: add, body: tree });
    tree.addEventListener('click', onClick); tree.addEventListener('dblclick', (e) => { const r = e.target.closest('.tr'); if (r && !e.target.closest('button,input')) A.beginRename(r.dataset.id); });
    tree.addEventListener('contextmenu', (e) => { const r = e.target.closest('.tr'); if (!r || e.target.tagName === 'INPUT') return; e.preventDefault(); if (!A.sel.includes(r.dataset.id)) A.select(r.dataset.id); ui.menu({ x: e.clientX, y: e.clientY }, A.rowMenu(A.node(r.dataset.id))); });
    tree.addEventListener('keydown', onKey); dragging();
    for (const ev of ['doc', 'select', 'results', 'job', 'mesh', 'geom', 'hidden', 'field', 'shown']) app.on(ev, () => ui.later('outline', draw));
    draw(); return pane;
  };
  function draw() {
    if (!tree || editing) return;
    rows = []; const walk = (n, depth) => { rows.push([n, depth]); if (n.kids.length && !A.closed.has(n.id)) n.kids.forEach((k) => walk(k, depth + 1)); };
    A.tree().forEach((n) => walk(n, 0));
    const lead = A.sel[A.sel.length - 1];
    tree.replaceChildren(...rows.map(([n, depth]) => {
      const s = A.state(n), sel = A.sel.includes(n.id), open = !A.closed.has(n.id), off = s.mark === 'off' || (n.group === 'part' && A.stage.isHidden(n.id));
      const el = h('div', { class: 'tr' + (depth === 0 ? ' top' : '') + (s.mark === 'off' ? ' is-off' : ''), role: 'treeitem', 'aria-selected': String(sel), 'aria-level': depth + 1, 'data-id': n.id, title: [s.why.length && s.mark !== 'ready' ? s.why.join('\n') : '', A.sw.knownText(knownId(n))].filter(Boolean).join('\n') || null },
        A.markEl(s.mark, s.why), depth ? h('span', { style: 'width:' + (depth - 1) * 14 + 'px;flex:none' }) : null,
        n.kids.length ? h('button', { type: 'button', class: 'fold' + (open ? ' open' : ''), tabIndex: -1, 'aria-label': open ? 'Fold' : 'Unfold', 'data-fold': 1 }, ui.icon('right')) : h('span', { style: 'width:16px;flex:none' }), ui.icon(n.icon), h('span', { class: 'nm' }, n.label), h('span', { class: 'bf' }, n.group === 'part' && A.stage.isHidden(n.id) ? 'hidden' : A.brief(n)),
        ['group', 'analysis', 'solution'].includes(n.group) ? h('button', { type: 'button', class: 'act', tabIndex: -1, 'data-add': 1, title: ADD_TITLE[n.id] || (n.group === 'solution' ? 'Add a result' : 'Add a load or support') }, ui.icon('plus')) : null,
        n.group !== 'group' || n.id === 'g:mesh' ? h('button', { type: 'button', class: 'act', tabIndex: -1, 'data-more': 1, title: 'More', 'aria-label': 'More for ' + n.label }, ui.icon('more')) : null);
      if (n.kids.length) el.setAttribute('aria-expanded', String(open)); if (n.id === lead) { el.dataset.lead = 1; el.id = 'row-lead'; tree.setAttribute('aria-activedescendant', 'row-lead'); } void off;
      return el;
    }));
    const l = rowEl(lead); if (l && l !== seen) { const b = tree.parentElement, y = l.offsetTop; if (y < b.scrollTop || y > b.scrollTop + b.clientHeight - 40) b.scrollTop = Math.max(0, y - b.clientHeight / 2); seen = l; }
  }
  let seen = null;
  function onClick(e) {
    const r = e.target.closest('.tr'); if (!r || e.target.tagName === 'INPUT') return; const id = r.dataset.id, n = A.node(id), b = e.target.closest('button');
    if (b && b.dataset.fold) { if (A.closed.has(id)) A.closed.delete(id); else A.closed.add(id); draw(); return; }
    if (b && b.dataset.add) { ui.menu(b, n.group === 'analysis' ? A.loadItems(n.analysis) : A.addItems(n)); return; }
    if (b && b.dataset.more) { if (!A.sel.includes(id)) A.select(id); ui.menu(b, A.rowMenu(n)); return; }
    if (e.ctrlKey || e.metaKey) A.select(A.sel.includes(id) ? A.sel.filter((x) => x !== id) : [...A.sel, id]);
    else if (e.shiftKey && anchor) { const ids = rows.map((q) => q[0].id), i = ids.indexOf(anchor), j = ids.indexOf(id); A.select(ids.slice(Math.min(i, j), Math.max(i, j) + 1).filter((x) => A.can(A.node(x)))); return; }
    else A.select(id, { force: true });
    anchor = id;
  }
  function onKey(e) {
    if (e.target.tagName === 'INPUT') return; const ids = rows.map((q) => q[0].id), i = ids.indexOf(A.sel[A.sel.length - 1]), n = A.node(ids[i]);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const t = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; A.select(e.shiftKey ? [...new Set([...A.sel, t])] : t); }
    else if (e.key === 'ArrowRight' && n) { if (n.kids.length && A.closed.has(n.id)) { A.closed.delete(n.id); draw(); } else if (n.kids.length) A.select(n.kids[0].id); }
    else if (e.key === 'ArrowLeft' && n) { if (n.kids.length && !A.closed.has(n.id)) { A.closed.add(n.id); draw(); } else if (n.parent) A.select(n.parent.id); }
    else if (e.key === 'Enter' && n) A.beginRename(n.id); else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && n) ui.menu(rowEl(n.id), A.rowMenu(n)); else return;
    e.preventDefault(); e.stopPropagation();
  }
  A.beginRename = function (id) {
    const n = A.node(id), r = rowEl(id); if (!n || !r || !A.can(n)) return; editing = id;
    const inp = h('input', { class: 'in', value: n.label, 'aria-label': 'New name' }), nm = r.querySelector('.nm'); r.querySelectorAll('.bf,.act').forEach((x) => x.remove()); nm.replaceWith(inp); inp.focus(); inp.select();
    const end = (ok) => { if (!editing) return; editing = null; if (ok) A.rename(id, inp.value); draw(); tree.focus({ preventScroll: true }); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); else if (e.key === 'Escape') end(false); }); inp.addEventListener('blur', () => end(true));
  };

  /* ---------- drag: loads and results between analyses or to reorder, and any item onto the geometry it should apply to ---------- */
  /* what a drop on the model would fill in: {key, allow} */
  function slot(n) {
    if (n.group === 'material') return { allow: 'body' }; if (n.group === 'named') return { key: 'scope', allow: 'face edge vertex body' };
    const defs = { load: S.load, result: S.result, connection: S.connection, meshLocal: S.meshLocal }[n.group], f = defs && defs[n.obj.kind].fields.filter((x) => x.t === 'scope' && x.allow); if (!f || !f.length) return null;
    const d = f.find((x) => !n.obj[x.k]) || f[f.length - 1]; return { key: f.length > 1 ? d.k : f[0].k, allow: d.allow };
  }
  function dragging() {
    let d = null, note = null; const clear = () => { for (const x of tree.children) x.classList.remove('over', 'drop-before'); };
    const say = (q, t) => { if (!t) { if (note) note.remove(); note = null; return; } if (!note) document.body.append((note = h('div', { class: 'dragnote' }))); note.textContent = t; note.style.left = Math.min(q.clientX + 14, innerWidth - note.offsetWidth - 6) + 'px'; note.style.top = q.clientY + 16 + 'px'; };
    tree.addEventListener('pointerdown', (e) => {
      const r = e.target.closest('.tr'); if (!r || e.button || e.pointerType === 'touch' || e.target.closest('button,input')) return; const n = A.node(r.dataset.id), moves = n && ['load', 'result'].includes(n.group), sl = n && n.obj && !['part', 'analysis', 'settings', 'solution', 'coord'].includes(n.group) ? slot(n) : null; if (!moves && !sl) return;
      d = { id: n.id, n, y: e.clientY, x: e.clientX, on: false, hit: null };
      const mv = (q) => {
        if (!d.on && Math.hypot(q.clientX - d.x, q.clientY - d.y) < 6) return; if (!d.on) { d.on = true; document.body.classList.add('dragging'); }
        clear(); d.to = null; d.hit = null; const t = document.elementFromPoint(q.clientX, q.clientY);
        if (sl && t && t.closest && t.closest('.p-stage .view')) { d.hit = A.stage.dragOver(q.clientX, q.clientY, sl.allow); const k = d.hit && d.hit[0].kind, w = { face: ['this face', 'faces'], edge: ['this edge', 'edges'], vertex: ['this corner', 'corners'], body: ['this body', 'bodies'] }[k]; say(q, k ? (n.group === 'material' ? 'Use ' : '') + n.label + (n.group === 'material' ? ' for ' : ' on ') + (d.hit.length > 1 ? d.hit.length + ' ' + w[1] : w[0]) : n.label + ': point at ' + sl.allow.split(' ').filter((x) => x !== 'node').map((x) => ({ face: 'a face', edge: 'an edge', vertex: 'a corner', body: 'a body' })[x]).join(' or ')); return; }
        A.stage.dragOver(null); say(q, ''); const row = t && t.closest && t.closest('.tr'), m = row && A.node(row.dataset.id);
        if (!moves || !m || !m.analysis || m.id === d.id) return; d.to = m.analysis.id; d.before = m.group === d.n.group ? m.id : null; row.classList.add(d.before ? 'drop-before' : 'over'); if (m.analysis !== n.analysis) say(q, 'Move to ' + m.analysis.name + ', or hold Ctrl to copy');
      };
      const up = (q) => {
        removeEventListener('pointermove', mv); removeEventListener('pointerup', up); document.body.classList.remove('dragging'); clear(); say(q, ''); const g = d; d = null; if (!g || !g.on) return; const hit = g.hit && g.hit.length ? g.hit : null; A.stage.dragOver(null);
        if (hit && n.group === 'material') app.edit('Assign material', (doc) => { for (const i of hit) doc.parts.find((p) => p.id === i.part).mat = n.id; });
        else if (hit) { const kind = hit[0].kind, cur = q.ctrlKey && A.node(n.id).obj[sl.key], old = cur && cur.kind === kind ? cur.items.filter((o) => !hit.some((i) => i.part === o[0] && i.id === o[1])) : []; A.stage.setPicked([]); app.edit('Apply ' + n.label, (doc) => { app.find(n.id, doc).obj[sl.key] = { kind, items: [...old, ...hit.map((i) => [i.part, i.id])] }; }); A.select(n.id, { force: true }); }
        else if (g.to) A.move(A.sel.includes(g.id) ? A.sel : [g.id], g.to, g.before, q.ctrlKey || q.altKey);
        const stop = (c) => { c.stopPropagation(); c.preventDefault(); }; tree.addEventListener('click', stop, { capture: true, once: true }); setTimeout(() => tree.removeEventListener('click', stop, true), 50);
      };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
  }
})();
