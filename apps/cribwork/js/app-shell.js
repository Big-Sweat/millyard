/* The top bar, keyboard shortcuts, the Analyze workspace layout, and start-up. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze || (TR.analyze = {});
  /* stacked timbers seen from the side: long beams with the cut ends of the crossing ones between them */
  const MARK = '<svg class="logo" viewBox="0 0 28 20" aria-hidden="true"><path d="M1 1h26v4H1zM1 11h26v4H1zM3.5 6h4v4h-4zM12 6h4v4h-4zM20.5 6h4v4h-4zM3.5 16h4v3h-4zM12 16h4v3h-4zM20.5 16h4v3h-4z" fill="currentColor"/></svg>';

  /* ---------- top bar ---------- */
  const ORDER = ['analyze', 'quick', 'impact', 'commands'];
  function topBar() {
    const top = document.getElementById('top');
    const name = h('span', { class: 'clip' }), file = ui.button({ kind: 'quiet', label: ' ', title: 'Project', menu: fileMenu }); file.classList.add('project'); file.querySelector('span').replaceWith(name);
    const tabs = h('div', { class: 'seg spacesw', role: 'tablist', 'aria-label': 'Workspace' }), pick = ui.button({ label: 'Analyze', menu: () => list().map((w) => ({ label: w.def.label, desc: w.def.hint, checked: app.ws === w.def.id, onClick: () => app.go(w.def.id) })) }); pick.classList.add('spacepick');
    const undo = ui.button({ icon: 'undo', kind: 'quiet', title: 'Undo', onClick: () => app.undo() }), redo = ui.button({ icon: 'redo', kind: 'quiet', title: 'Redo', onClick: () => app.redo() });
    const units = ui.select({ label: 'Units', options: TR.unitSystems.map((u) => [u.id, u.label]), value: app.doc.units, onChange: (v) => app.setUnits(v) }); units.classList.add('units');
    let findKey; const find = h('button', { type: 'button', class: 'btn findbox', 'aria-label': 'Search for anything', on: { click: () => A.search && A.search() } }, ui.icon('search'), h('span', { class: 'grow' }, 'Search or add'), findKey = h('span', { class: 'faint tight' }, A.sw.keyText('search')));
    const prefs = ui.button({ icon: 'gear', kind: 'quiet', title: 'Preferences', onClick: () => A.sw.prefs() }), help = ui.button({ icon: 'help', kind: 'quiet', title: 'Help', onClick: () => A.help && A.help() });
    top.append(h('span', { class: 'brand', title: 'Cribwork' }, h('span', { html: MARK }), h('b', null, 'Cribwork')), file, tabs, pick, h('span', { class: 'grow' }), find, h('span', { class: 'bar' }, undo, redo), units, prefs, help);
    const list = () => Object.values(app.spaces).sort((a, b) => (ORDER.indexOf(a.def.id) + 9) % 9 - (ORDER.indexOf(b.def.id) + 9) % 9);
    const paint = () => {
      name.textContent = app.doc.name; file.title = app.doc.name;
      tabs.replaceChildren(...list().map((w) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(app.ws === w.def.id), title: w.def.hint, on: { click: () => app.go(w.def.id) } }, w.def.label)));
      const cur = app.spaces[app.ws]; if (cur) pick.querySelector('span').textContent = cur.def.label;
      const u = app.canUndo(), r = app.canRedo(); undo.disabled = !u; undo.title = u ? 'Undo ' + u.toLowerCase() + ' (' + A.sw.keyText('undo') + ')' : 'Nothing to undo'; redo.disabled = !r; redo.title = r ? 'Redo ' + r.toLowerCase() + ' (' + A.sw.keyText('redo') + ')' : 'Nothing to redo';
      units.set(app.doc.units); const k = A.sw.keyText('prefs'); prefs.title = 'Preferences' + (k ? ' (' + k + ')' : '');
    };
    app.on('switch', () => { findKey.textContent = A.sw.keyText('search'); });
    for (const e of ['doc', 'workspace', 'workspaces']) app.on(e, () => ui.later('top', paint)); paint();
  }
  function fileMenu() {
    const F = A.files || {};
    return [{ label: 'New project', icon: 'file', onClick: () => F.fresh() }, { label: 'Open or import…', icon: 'open', key: A.sw.keyText('open'), desc: 'Project, STEP, IGES, STL, Abaqus .inp and other meshes', onClick: () => F.open() }, { label: 'Save project', icon: 'save', key: A.sw.keyText('save'), onClick: () => F.save() }, { label: 'Rename…', icon: 'edit', onClick: async () => { const n = await ui.ask('Project name', app.doc.name); if (n && n.trim()) app.edit('Rename project', (d) => { d.name = n.trim(); }); } }, '-', { label: 'Examples…', icon: 'layers', desc: 'Ready to solve, one for each kind of analysis', onClick: () => F.examples() }, { label: 'New from a shape…', icon: 'solid', onClick: () => F.shapes() }, { label: 'Bring your work…', icon: 'open', desc: 'From another analysis package, step by step', onClick: () => A.sw.bring() }, '-', { label: 'Report…', icon: 'report', onClick: () => A.report && A.report() }, { label: 'Export…', icon: 'download', desc: 'Mesh, results, or a deck for another solver', onClick: () => F.exportMenu() }, { label: 'Preferences…', icon: 'gear', key: A.sw.keyText('prefs'), desc: 'Mouse, keys, panels, units', onClick: () => A.sw.prefs() }, { label: 'Speed test…', icon: 'chart', desc: 'One core, all cores, graphics card', onClick: () => A.sw.speed() }, '-', { head: 'Units' }, ...TR.unitSystems.map((u) => ({ label: u.label, checked: u.id === app.doc.units, onClick: () => app.setUnits(u.id) }))];
  }
  A.fileMenu = fileMenu;

  /* ---------- the Analyze layout ---------- */
  /* a splitter: drag it, move it with the arrow keys, double-click for the normal size. mid is the one between outline and settings, in per cent */
  const GRIPS = { 'grip-l': ['wl', 1, 200, () => innerWidth * 0.4, 'outline', 'Width of the outline'], 'grip-r': ['wr', -1, 260, () => innerWidth * 0.45, 'details', 'Width of the settings'], 'grip-b': ['hd', -1, 120, () => innerHeight * 0.65, 'dock', 'Height of the charts'], 'grip-m': ['hs', -1, 15, () => 85, 'details', 'Height of the settings'] };
  function resizer(cls) {
    const [prop, sign, lo, hi, pane, label] = GRIPS[cls], horiz = cls === 'grip-l' || cls === 'grip-r', root = document.documentElement, unit = cls === 'grip-m' ? '%' : 'px', saved = app.pref(prop); if (saved) root.style.setProperty('--' + prop, saved + unit);
    const el = h('div', { class: 'grip ' + cls, role: 'separator', tabIndex: 0, 'aria-label': label, 'aria-orientation': horiz ? 'vertical' : 'horizontal' });
    const size = () => { const b = A.panes[pane].getBoundingClientRect(); return horiz ? b.width : unit === '%' ? (100 * b.height) / el.parentElement.clientHeight : b.height; }, put = (v) => { v = Math.max(lo, Math.min(hi(), v)); root.style.setProperty('--' + prop, v + unit); return v; };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.setPointerCapture(e.pointerId); const p0 = horiz ? e.clientX : e.clientY, s0 = size(), per = unit === '%' ? 100 / el.parentElement.clientHeight : 1; let v = null;
      const mv = (q) => { v = put(s0 + sign * per * ((horiz ? q.clientX : q.clientY) - p0)); }, end = () => { el.removeEventListener('pointermove', mv); if (v != null) app.pref(prop, Math.round(v * 10) / 10); };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', end, { once: true }); el.addEventListener('pointercancel', end, { once: true });
    });
    el.addEventListener('dblclick', () => { root.style.removeProperty('--' + prop); app.pref(prop, false); });
    el.addEventListener('keydown', (e) => { const d = { ArrowLeft: horiz && -1, ArrowRight: horiz && 1, ArrowUp: !horiz && -1, ArrowDown: !horiz && 1 }[e.key]; if (d) { e.preventDefault(); app.pref(prop, Math.round(put(size() + sign * d * (unit === '%' ? 4 : 16)))); } });
    return el;
  }
  A.resetPanels = () => { for (const [prop] of Object.values(GRIPS)) { document.documentElement.style.removeProperty('--' + prop); app.pref(prop, false); } };
  A.drawer = function (which) { const el = document.querySelector('.an'); if (!el) return; const on = which && el.dataset.drawer !== which; el.dataset.drawer = on ? which : ''; for (const b of el.querySelectorAll('.tabsbar button')) b.setAttribute('aria-pressed', String(b.dataset.d === el.dataset.drawer)); };
  app.workspace({
    id: 'analyze', label: 'Analyze', hint: 'The full tool: mesh, loads, solve, results', keep: true,
    mount(el) {
      const P = (A.panes = { outline: A.outlinePane(), stage: A.stagePane(), details: A.detailsPane(), dock: A.dockPane() });
      P.outline.classList.add('p-outline'); P.details.classList.add('p-details'); P.dock.classList.add('p-dock'); P.stage.classList.add('p-stage');
      const tabs = h('nav', { class: 'tabsbar' }, [['outline', 'Outline', 'outline'], ['details', 'Settings', 'settings'], ['dock', 'Charts', 'chart']].map(([d, label, icon]) => h('button', { type: 'button', 'data-d': d, 'aria-pressed': 'false', on: { click: () => A.drawer(d) } }, ui.icon(icon), label)));
      el.append(h('div', { class: 'an', 'data-drawer': '', 'data-side': A.sw.cfg.side }, P.outline, resizer('grip-m'), P.details, resizer('grip-l'), P.stage, resizer('grip-b'), P.dock, resizer('grip-r'), tabs));
      app.on('select', () => { if (innerWidth < 640) A.drawer(''); });
    },
    show() { if (A.stage) A.stage.wake(); }
  });

  /* ---------- keys: the table is in app-switch.js, Escape always means the same ---------- */
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && app.ws === 'analyze' && A.stage && !document.querySelector('.veil') && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) A.stage.escape(); });

  /* ---------- start ---------- */
  app.boot = async function () {
    app.started = true;
    topBar();
    addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
    addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
    addEventListener('drop', (e) => { document.body.classList.remove('dropping'); if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); A.files.take([...e.dataTransfer.files]); } });
    const hot = window.claude && window.claude.hot && window.claude.hot.data, kept = (await app.restore()) || (hot && hot.doc ? { doc: hot.doc, assets: {} } : null);
    try { if (window.claude && window.claude.hot && window.claude.hot.snapshot) window.claude.hot.snapshot(() => ({ doc: app.doc })); } catch (e) { /* not hosted */ }
    app.go('analyze');
    /* index.html#start=quick opens in that workspace, now or later: the launcher starts them this way */
    const start = () => { const m = /[#&]start=([a-z-]+)/.exec(location.hash); if (!m) return; history.replaceState(null, '', location.pathname + location.search); if (m[1] !== app.ws) app.go(m[1]); }; addEventListener('hashchange', start);
    if (kept) { app.load(kept.doc, { assets: kept.assets }); A.select(app.doc.analyses[0] ? app.doc.analyses[0].id : 'g:geometry'); }
    else if (TR.examples && TR.examples.length) A.files.example(TR.examples[0], true);
    start(); app.emit('ready');
  };
})();
