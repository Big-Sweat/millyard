/* Feeling at home: what a person used before, and everything that follows from it. TR.analyze.sw
     sw.cfg                       the settings, kept in this browser
     sw.use(id)                   take over a whole preset ; sw.set(key, value) one setting
     sw.known(id) -> text         the usual name of a thing in the person's earlier tool, '' when it is the same or hints are off
     sw.words[id]                 extra search words (phrases between commas) ; ids are 'load.fixed', 'field.large', 'act.mesh', 'do.fit' ...
     sw.actions                   every command that has a key ; sw.keyText(id) ; sw.tip(el, text, id) keeps a tooltip's key up to date
     sw.prefs() sw.bring() sw.guide.start() sw.welcome() sw.arrived(name, r)
   Events: app 'switch' after any change.

   WHERE THE BINDINGS COME FROM (looked up 22 Dec 2026). Anything not found in a source stays at Cribwork's own setting.
   Ansys Mechanical   ansyshelp.ansys.com 2024 R2, "Graphics Interaction" options: middle = rotate, Ctrl+middle = pan, Shift+middle = zoom,
                      right drag = box zoom, wheel = zoom. "Hotkeys and Keyboard Shortcuts": F5 solve, F7 fit, Z zoom to the picked item, H isometric,
                      F9 / Shift+F9 / Ctrl+F9 hide, show all, hide the others, N named selection, P play, F2 rename, Shift+F2 extend to limits,
                      Ctrl+P/E/F/B pick vertices, edges, faces, bodies, Ctrl+A pick all, number pad 1 +Z, 2 -Y, 3 +X, 7 -X, 8 +Y, 9 -Z, 0 and 5 isometric, 4 previous.
                      The pages don't say which way the wheel goes, so it stays at ours. Ctrl+D and Ctrl+O fold panes there; ours keep duplicate and open.
   Abaqus/CAE         abaqus-docs.mit.edu 2017, "Using view manipulation shortcuts": Ctrl+Alt with left = rotate, middle = pan, right = magnify.
                      Wheel direction and view keys: not in the pages found, left at ours.
   SOLIDWORKS         blogs.solidworks.com "How do I manipulate my model view": middle = rotate, Ctrl+middle = pan, Shift+middle = zoom,
                      wheel towards you zooms in. blogs.solidworks.com "Shortcuts for beginners": F fit, Ctrl+7 isometric, Ctrl+8 normal to.
                      GoEngineer quick reference: Ctrl+1..6 front, back, left, right, top, bottom, Tab hides what is under the pointer, Shift+Tab shows it, W command search.
   Femap, Patran      No maker's page on the mouse was readable, so the mouse stays at ours. defkey.com list for Femap 2020.2 (third party): Ctrl+A autoscale, F3-F12 tools that have no match here.
   Fusion, Inventor   help.autodesk.com Fusion preferences reference: middle = pan, Shift+middle = orbit, Ctrl+Shift+middle or wheel = zoom.
                      help.autodesk.com Inventor 2020 and 2026: wheel button = pan, wheel forward = zoom in, hold F2 / F3 / F4 and drag = pan, zoom, rotate,
                      F5 previous view, F6 isometric view, Alt+V visibility. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, app = TR.app, ui = app.ui, h = ui.h, A = TR.analyze, sw = (A.sw = {});
  const MAC = /Mac|iP(hone|ad)/.test(navigator.platform);

  /* =====================================================================================
     Presets: independent settings that are switched together
     ===================================================================================== */
  /* mouse: '' = Cribwork's own way. Letters: C ctrl, S shift, A alt, then L M R for the button */
  const OWN = { from: null, mouse: { rotate: '', pan: '', zoom: '', box: '' }, held: false, wheel: 'in', keys: {}, side: 'right', up: 'z', units: null, hints: true, words: '' };
  const PRESETS = (sw.presets = {
    mechanical: {
      label: 'Ansys Mechanical', mouse: { rotate: 'M', pan: 'C+M', zoom: 'S+M', box: 'R' }, side: 'under',
      keys: {
        solve: ['F5', 'Ctrl+Enter'], fit: ['F7', 'F'], fitPicked: ['Z', 'Shift+F'], iso: ['H', 'Num 0', 'Num 5', 'I'], back: ['Num 4', 'B'], hide: ['F9'], showAll: ['Shift+F9', 'U'], hideOthers: ['Ctrl+F9', 'Shift+H'],
        face: ['Ctrl+F', '1'], edge: ['Ctrl+E', '2'], vertex: ['Ctrl+P', '3'], body: ['Ctrl+B', '4'], chain: ['Shift+F2', 'T'], named: ['N', 'Shift+N'], normalTo: ['Shift+V'], play: ['P', 'Space'], probe: ['O'],
        xp: ['Num 3', 'X'], xm: ['Num 7', 'Shift+X'], yp: ['Num 8', 'Y'], ym: ['Num 2', 'Shift+Y'], zp: ['Num 1'], zm: ['Num 9', 'Shift+Z']
      }
    },
    abaqus: { label: 'Abaqus', mouse: { rotate: 'C+A+L', pan: 'C+A+M', zoom: 'C+A+R', box: '' } },
    solidworks: {
      label: 'SolidWorks Simulation', mouse: { rotate: 'M', pan: 'C+M', zoom: 'S+M', box: '' }, wheel: 'out',
      keys: { iso: ['Ctrl+7', 'I'], zp: ['Ctrl+1', 'Z'], zm: ['Ctrl+2', 'Shift+Z'], xm: ['Ctrl+3', 'Shift+X'], xp: ['Ctrl+4', 'X'], yp: ['Ctrl+5', 'Y'], ym: ['Ctrl+6', 'Shift+Y'], normalTo: ['Ctrl+8', 'N'], hide: ['Tab', 'H'], showLast: ['Shift+Tab'], search: ['Ctrl+K', 'W'] }
    },
    nastran: { label: 'Nastran with Femap or Patran', keys: { fit: ['Ctrl+A', 'F'], selectAll: [] } },
    fusion: { label: 'Fusion or Inventor', mouse: { rotate: 'S+M', pan: 'M', zoom: 'C+S+M', box: '' }, held: true, keys: { iso: ['F6', 'I'], back: ['F5', 'B'], hide: ['Alt+V', 'H'] } },
    none: { label: 'None of these' }
  });
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const saved = app.pref('switch');
  sw.cfg = Object.assign(clone(OWN), saved); sw.cfg.mouse = Object.assign({}, OWN.mouse, saved && saved.mouse);
  const changed = () => { app.pref('switch', sw.cfg); sw.layout(); app.emit('switch', sw.cfg); };
  sw.use = function (id) {
    const p = PRESETS[id]; if (!p) return; const { label, ...set } = clone(p);
    sw.cfg = Object.assign(clone(OWN), set, { from: id, units: sw.cfg.units, up: sw.cfg.up, words: id === 'none' ? '' : id }); sw.cfg.mouse = Object.assign({}, OWN.mouse, set.mouse);
    changed();
  };
  sw.set = (k, v) => { sw.cfg[k] = v; changed(); };
  /* where the settings panel sits; the grid itself is in app.css */
  sw.layout = function () { const an = document.querySelector('.an'); if (!an || an.dataset.side === sw.cfg.side) return; an.dataset.side = sw.cfg.side; if (A.stage && A.stage.viewer) A.stage.wake(); };

  /* =====================================================================================
     Mouse: works on every 3D view, by telling the viewer what a press means
     ===================================================================================== */
  let held = null, heldUsed = false;
  const HOW = { rotate: 'orbit', pan: 'pan', zoom: 'zoom', box: 'zoombox' };
  sw.mouseFor = function (e) {
    if (held && e.button === 0) { heldUsed = true; return { F2: 'pan', F3: 'zoom', F4: 'orbit' }[held]; }
    const key = (e.ctrlKey || e.metaKey ? 'C+' : '') + (e.shiftKey ? 'S+' : '') + (e.altKey ? 'A+' : '') + ('LMR'[e.button] || '?');
    for (const k in HOW) if (sw.cfg.mouse[k] === key) return HOW[k];
    return null;
  };
  const V = TR.Viewer && TR.Viewer.prototype;
  if (V && V._down && V._wheel) {
    const down = V._down, wheel = V._wheel;
    V._down = function (e) { down.call(this, e); const how = e.pointerType === 'touch' ? null : sw.mouseFor(e); if (how && this._drag && !this._drag.grip) this._drag.how = how; };
    V._wheel = function (e) { // a pinch on a touchpad arrives as ctrl + wheel and is never turned round
      wheel.call(this, sw.cfg.wheel === 'out' && !e.ctrlKey ? { preventDefault: () => e.preventDefault(), clientX: e.clientX, clientY: e.clientY, deltaY: -e.deltaY, deltaMode: e.deltaMode, ctrlKey: false } : e);
    };
  }
  /* standard views with Y pointing up, for models drawn that way */
  const YUP = { iso: [[1, 0.8165, 1], [0, 1, 0]], x: [[1, 0, 0], [0, 1, 0]], '-x': [[-1, 0, 0], [0, 1, 0]], y: [[0, 1, 0], [0, 0, -1]], '-y': [[0, -1, 0], [0, 0, 1]], z: [[0, 0, 1], [0, 1, 0]], '-z': [[0, 0, -1], [0, 1, 0]] };
  if (V && V.view && V.lookFrom) { const view = V.view; V.view = function (name, o) { const y = sw.cfg.up === 'y' && YUP[name]; return y ? this.lookFrom(y[0], y[1], o) : view.call(this, name, o); }; }
  const BTN = { L: 'left button', M: 'middle button', R: 'right button' }, FALL = { rotate: 'the middle or right button', pan: 'Shift and the middle or right button', zoom: 'the wheel', box: '' };
  const comboText = (c) => { const p = c.split('+'), b = BTN[p.pop()], m = p.map((x) => ({ C: MAC ? '⌘' : 'Ctrl', S: 'Shift', A: 'Alt' })[x]).join(' + '); return (m ? m + ' and ' : '') + 'the ' + b; };
  sw.mouseText = (act) => (sw.cfg.mouse[act] ? comboText(sw.cfg.mouse[act]) : FALL[act]);

  /* =====================================================================================
     Keys: one table for the keyboard, menus, tooltips, search and help
     ===================================================================================== */
  const st = () => A.stage, grow = (by) => () => { const p = st().picked(); if (!p.length || !A.RULES.find((r) => r[0] === by)[2].includes(p[0].kind)) return app.say('Pick a face or edge first.'); st().setPicked(A.grow(by, p)); };
  const look = (d) => () => st().view(d), act = (id, group, label, keys, run, o) => Object.assign({ id, group, label, keys, run }, o);
  const ACTIONS = (sw.actions = [
    act('search', 'Work', 'Search for anything, or add it', ['Ctrl+K'], () => A.search(), { any: 1, typing: 1 }), act('solve', 'Work', 'Solve the current analysis', ['F9', 'Ctrl+Enter'], () => A.solveCurrent(), { typing: 1 }), act('mesh', 'Work', 'Make the mesh', ['M'], () => A.mesh()),
    act('addLoad', 'Work', 'Add a load or support where you picked', ['L'], () => { const a = A.current(); if (!a) return app.say('Add an analysis first. Use Add in the outline.'); ui.menu(st().at(), A.loadItems(a)); }), act('addResult', 'Work', 'Add a result', ['R'], () => { const a = A.current(); if (a) ui.menu(st().at(), A.resultItems(a)); }),
    act('named', 'Work', 'Name the picked geometry', ['Shift+N'], () => A.addNamed()), act('undo', 'Work', 'Undo', ['Ctrl+Z'], () => app.undo(), { any: 1 }), act('redo', 'Work', 'Redo', ['Ctrl+Y', 'Ctrl+Shift+Z'], () => app.redo(), { any: 1 }),
    act('save', 'Work', 'Save the project file', ['Ctrl+S'], () => A.files.save(), { any: 1, typing: 1 }), act('open', 'Work', 'Open or import a file', ['Ctrl+O'], () => A.files.open(), { any: 1, typing: 1 }), act('prefs', 'Work', 'Preferences', ['Ctrl+,'], () => sw.prefs(), { any: 1, typing: 1 }), act('help', 'Work', 'Help', ['?'], () => A.help()),
    act('rename', 'Outline', 'Rename', ['F2'], () => A.beginRename && A.beginRename(A.sel[0])), act('duplicate', 'Outline', 'Duplicate', ['Ctrl+D'], () => A.duplicate(A.sel)), act('remove', 'Outline', 'Delete', ['Delete'], () => A.remove(A.sel)),
    act('copy', 'Outline', 'Copy loads or results', ['Ctrl+C'], () => A.copy(), { when: () => String(getSelection()) === '' && A.canCopy() }), act('paste', 'Outline', 'Paste them into the selected analysis', ['Ctrl+V'], () => A.paste(), { when: () => A.canPaste() }),
    act('face', 'Picking', 'Pick faces', ['1'], () => st().kind('face')), act('edge', 'Picking', 'Pick edges', ['2'], () => st().kind('edge')), act('vertex', 'Picking', 'Pick corners', ['3'], () => st().kind('vertex')), act('body', 'Picking', 'Pick bodies', ['4'], () => st().kind('body')),
    act('selectAll', 'Picking', 'Pick everything of that kind', ['Ctrl+A'], () => st().pickAll()), act('sameSize', 'Picking', 'Also pick the same size', ['S'], grow('size')), act('chain', 'Picking', 'Also pick smoothly connected faces', ['T'], grow('tangent')), act('touching', 'Picking', 'Also pick touching faces', ['G'], grow('touching')),
    act('fit', 'View', 'Fit the model in view', ['F'], () => st().fit()), act('fitPicked', 'View', 'Zoom to what is picked', ['Shift+F'], () => st().fitPicked()), act('back', 'View', 'Previous view', ['B'], () => st().back()), act('normalTo', 'View', 'Look straight at the picked face', ['N'], () => st().normalTo()), act('iso', 'View', 'Angled view', ['I'], look('iso')),
    act('xp', 'View', 'Look from +X', ['X'], look('x')), act('xm', 'View', 'Look from −X', ['Shift+X'], look('-x')), act('yp', 'View', 'Look from +Y', ['Y'], look('y')), act('ym', 'View', 'Look from −Y', ['Shift+Y'], look('-y')), act('zp', 'View', 'Look from +Z', ['Z'], look('z')), act('zm', 'View', 'Look from −Z', ['Shift+Z'], look('-z')),
    act('hide', 'View', 'Hide the picked bodies, or the one under the pointer', ['H'], () => st().hideNow()), act('hideOthers', 'View', 'Hide all the others', ['Shift+H'], () => st().hideOthers()), act('showLast', 'View', 'Bring back the last hidden body', [], () => st().showLast()), act('showAll', 'View', 'Show all bodies', ['U'], () => st().showAll()), act('section', 'View', 'Cut with a plane', ['C'], () => st().section(!st().hasSection())),
    act('probe', 'Results', 'Probe the shown result', ['P'], () => st().toggleProbe()), act('extremes', 'Results', 'Show or hide largest and smallest', ['E'], () => st().toggleExtremes()), act('play', 'Results', 'Play or stop the animation', ['Space'], () => st().play())
  ]);
  const byId = new Map(ACTIONS.map((a) => [a.id, a]));
  const keysOf = (sw.keysOf = (id) => sw.cfg.keys[id] || byId.get(id).keys);
  const pretty = (c) => (MAC ? c.replace('Ctrl+', '⌘').replace('Alt+', '⌥') : c).replace(/\+(?=.)/g, ' ').replace('Delete', 'Del');
  sw.keyText = (id) => { const k = byId.has(id) && keysOf(id)[0]; return k ? pretty(k) : ''; };
  sw.keysText = (id) => keysOf(id).map(pretty).join(' or ');
  const tips = new Map();
  sw.tip = (el, text, id) => { const set = () => { const k = sw.keyText(id); el.title = text + (k ? ' (' + k + ')' : ''); if (!el.querySelector('span')) el.setAttribute('aria-label', text); }; tips.set(el, set); set(); return el; };
  app.on('switch', () => { for (const [el, set] of tips) if (el.isConnected) set(); });

  /* a key press as text, such as 'Ctrl+Shift+F2'. Letters and digits go by what the key says, whatever the layout does with Shift or Alt */
  const combo = (sw.combo = function (e) {
    let k = e.key, s = e.shiftKey; const c = e.code || '', m = e.ctrlKey || e.metaKey;
    if (/^Numpad\d$/.test(c) && /^\d$/.test(k)) k = 'Num ' + k; else if (/^Digit\d$/.test(c)) k = c.slice(5); else if (e.altKey && /^Key[A-Z]$/.test(c)) k = c.slice(3); else if (k === ' ') k = 'Space'; else if (k === 'Backspace' && MAC) k = 'Delete';
    else if (k && k.length === 1) { const letter = k.toUpperCase() !== k.toLowerCase(); k = k.toUpperCase(); if (!letter && !m) s = false; }
    return (m ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (s ? 'Shift+' : '') + k;
  });
  const isTyping = (t) => /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable;
  addEventListener('keydown', (e) => {
    if (e.defaultPrevented || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key) || document.querySelector('.veil,.finder,.capturing')) return;
    const t = e.target.closest ? e.target : document.body, typing = isTyping(t), an = app.ws === 'analyze', c = combo(e); if (t.closest('.menu')) return;
    if (an && !typing && sw.cfg.held && /^F[234]$/.test(c)) { if (held !== c) { held = c; heldUsed = false; } e.preventDefault(); e.stopPropagation(); return; }
    let a = ACTIONS.find((x) => keysOf(x.id).includes(c)); if (!a && c.startsWith('Num ')) a = ACTIONS.find((x) => keysOf(x.id).includes(c.slice(4)));
    if (!a || (!an && !(a.any && /^(Ctrl\+|F\d)/.test(c))) || (typing && !(a.typing && /^(Ctrl\+|F\d)/.test(c))) || (a.when && !a.when())) return;
    if (/Tab$/.test(c) && !(st() && st().over)) return; // Tab still moves between controls unless the pointer is on the model
    if (c === 'Space' && t.closest('button,a,[role=option],[role=button],[role=tab]')) return;
    e.preventDefault(); e.stopPropagation(); a.run();
  }, true);
  addEventListener('keyup', (e) => { if (e.key !== held) return; const k = held; held = null; if (!heldUsed && k === 'F2') byId.get('rename').run(); }, true);
  addEventListener('blur', () => { held = null; });

  /* copies of loads and results wait here for another analysis */
  let clip = [];
  const copyable = () => A.sel.map(A.node).filter((n) => n && (n.group === 'load' || n.group === 'result'));
  A.canCopy = () => copyable().length > 0; A.canPaste = () => clip.length > 0 && app.doc.analyses.length > 0;
  A.copy = function () { const ns = copyable(); if (!ns.length) return app.say('Select a load, support or result in the outline first.'); clip = ns.map((n) => ({ group: n.group, obj: app.clone(n.obj) })); app.say((ns.length === 1 ? ns[0].label : ns.length + ' items') + ' copied. Select an analysis and press ' + sw.keyText('paste') + '.'); };
  A.paste = function (aid) {
    const n = A.primary(), to = app.doc.analyses.find((a) => a.id === (aid || (n && n.analysis && n.analysis.id))) || A.current(), fit = clip.filter((c) => S[c.group][c.obj.kind].on.includes(to.type)), ids = [];
    if (!fit.length) return app.say((clip.length === 1 ? clip[0].obj.name + ' doesn’t' : 'None of these') + ' apply to ' + to.name + '.', 'bad');
    app.edit('Paste into ' + to.name, (d) => { const a = d.analyses.find((x) => x.id === to.id); for (const c of fit) { const list = c.group === 'load' ? a.loads : a.results, o = app.clone(c.obj); o.id = TR.uid(c.group[0]); o.name = A.uniq(o.name, list); list.push(o); ids.push(o.id); } });
    A.select(ids); if (fit.length < clip.length) app.say(clip.length - fit.length + ' didn’t apply to ' + to.name + ' and stayed out.');
  };

  /* =====================================================================================
     Usual names elsewhere. Only where they differ from ours. Ids as in the search list
     ===================================================================================== */
  const NAMES = {
    mechanical: {
      'g:materials': 'Engineering data', 'field.steps': 'Number of steps', 'field.sub0': 'Initial substeps', 'field.subMin': 'Minimum substeps', 'field.subMax': 'Maximum substeps', 'field.autoSub': 'Auto time stepping', 'field.maxIt': 'NEQIT', 'field.stabil': 'Stabilization', 'field.solver': 'Solver type', 'field.tolF': 'Force convergence', 'field.capture': 'Capture curvature',
      'meshLocal.size': 'Body, face or edge sizing', 'mesh.size': 'Global element size', 'result.contactTool': 'Contact tool', 'result.safety': 'Stress tool', 'result.fatigue': 'Fatigue tool', 'result.path': 'Construction geometry path, linearized stress', 'result.density': 'Topology density', 'result.beamForces': 'Beam tool, axial force, bending moment', 'result.history': 'Chart', 'result.vectorPrin': 'Vector principal stress',
      'act.contacts': 'Create automatic connections', 'act.params': 'Design points', 'act.meshStudy': 'Convergence', 'act.library': 'Engineering data sources', 'act.off': 'Suppress', 'act.section': 'Section plane', 'act.commands': 'Commands snippet', 'load.initVel': 'Initial conditions, velocity', 'act.prestress': 'Pre-stress environment', 'do.chain': 'Extend to limits', 'field.mat': 'Material assignment'
    },
    abaqus: {
      'analysis.static': 'Static, General', 'analysis.modal': 'Frequency', 'analysis.harmonic': 'Steady-state dynamics', 'analysis.transient': 'Dynamic, Implicit', 'analysis.explicit': 'Dynamic, Explicit', 'analysis.buckling': 'Buckle', 'analysis.random': 'Random response', 'analysis.thermal': 'Heat transfer, steady-state', 'analysis.thermalT': 'Heat transfer, transient',
      'load.fixed': 'Encastre', 'load.disp': 'Displacement/Rotation', 'load.remoteDisp': 'Coupling', 'load.frictionless': 'Symmetry, XSYMM', 'load.elasticSup': 'Elastic foundation', 'load.simpleSup': 'Pinned', 'load.force': 'Concentrated force', 'load.linePressure': 'Line load', 'load.remoteForce': 'Force on a coupling', 'load.bolt': 'Bolt load', 'load.gravity': 'Gravity', 'load.accel': 'Body force', 'load.rotvel': 'Rotational body force', 'load.tempLoad': 'Predefined temperature', 'load.initVel': 'Predefined velocity', 'load.heatFlux': 'Surface heat flux', 'load.heatFlow': 'Concentrated heat flux', 'load.heatGen': 'Body heat flux', 'load.convection': 'Surface film condition', 'load.radiation': 'Surface radiation', 'load.temp': 'Temperature boundary condition', 'load.rigidWall': 'Analytical rigid surface',
      'connection.contact': 'Interaction, or tie constraint', 'connection.joint': 'Connector', 'connection.spring': 'Springs/Dashpots', 'connection.pointMass': 'Inertia', 'connection.beamConn': 'Fastener or beam connector', 'g:named': 'Sets and surfaces', 'g:connections': 'Interactions and constraints', 'g:coords': 'Datum CSYS', 'meshLocal.size': 'Local seeds', 'mesh.size': 'Global seeds', 'meshLocal.method': 'Mesh controls', 'mesh.order': 'Element type, geometric order',
      'field.large': 'Nlgeom', 'field.steps': 'Steps', 'field.sub0': 'Initial increment', 'field.subMax': 'Smallest increment', 'field.autoSub': 'Automatic incrementation', 'field.stabil': 'Automatic stabilization', 'field.massScale': 'Mass scaling', 'field.plastic': 'Plastic', 'field.E': 'Elastic', 'field.thick': 'Shell section thickness', 'field.sec': 'Beam profile', 'field.offBy': 'Interference fit', 'field.inertiaRelief': 'Inertia relief',
      'result.vonMises': 'S, Mises', 'result.principal': 'S, Max. Principal', 'result.intensity': 'S, Tresca', 'result.deform': 'U, Magnitude', 'result.deformDir': 'U1, U2, U3', 'result.normalStress': 'S11, S22, S33', 'result.shearStress': 'S12, S13, S23', 'result.plasticStrain': 'PEEQ', 'result.contactTool': 'CPRESS, COPEN', 'result.reaction': 'RF', 'result.momentR': 'RM', 'result.temperature': 'NT11', 'result.heatFluxR': 'HFL', 'result.energy': 'ELSE, ALLSE', 'result.beamForces': 'SF, SM', 'result.history': 'XY data', 'result.path': 'XY data along a path', 'result.normalStrain': 'E11, E22, E33',
      'act.contacts': 'Find contact pairs', 'act.solve': 'Submit job', 'act.section': 'View cut', 'act.commands': 'Script', 'act.meshStudy': 'Mesh convergence', 'do.showAll': 'Display group, all'
    },
    solidworks: {
      'analysis.static': 'Static study', 'analysis.modal': 'Frequency study', 'analysis.buckling': 'Buckling study', 'analysis.harmonic': 'Linear dynamic study, harmonic', 'analysis.random': 'Linear dynamic study, random vibration', 'analysis.spectrum': 'Linear dynamic study, response spectrum', 'analysis.transient': 'Linear or nonlinear dynamic study', 'analysis.explicit': 'Drop test study', 'analysis.thermal': 'Thermal study', 'analysis.thermalT': 'Thermal study, transient', 'analysis.topo': 'Topology study',
      'load.fixed': 'Fixed geometry', 'load.frictionless': 'Roller/Slider', 'load.disp': 'Use reference geometry', 'load.cylSup': 'Fixed hinge, or on cylindrical faces', 'load.simpleSup': 'Immovable (no translation)', 'load.moment': 'Torque', 'load.rotvel': 'Centrifugal force', 'load.remoteForce': 'Remote load', 'load.remoteDisp': 'Remote displacement', 'load.bolt': 'Bolt connector', 'load.gravity': 'Gravity', 'load.tempLoad': 'Temperature', 'load.heatFlow': 'Heat power', 'load.hydro': 'Nonuniform pressure',
      'connection.contact': 'Component or local interaction', 'connection.joint': 'Pin or link connector', 'connection.spring': 'Spring connector', 'connection.pointMass': 'Distributed or remote mass', 'connection.beamConn': 'Bolt or rigid connector', 'g:connections': 'Connections', 'meshLocal.size': 'Mesh control', 'mesh.size': 'Mesh density', 'mesh.order': 'Draft or high quality mesh',
      'field.large': 'Large displacement', 'field.weak': 'Soft springs to stabilize the model', 'field.inertiaRelief': 'Inertial relief', 'field.thick': 'Shell definition', 'field.solver': 'Solver', 'field.offBy': 'Shrink fit', 'result.vonMises': 'VON: von Mises stress', 'result.deform': 'URES: resultant displacement', 'result.deformDir': 'UX, UY, UZ', 'result.principal': 'P1, P2, P3', 'result.intensity': 'INT', 'result.normalStress': 'SX, SY, SZ', 'result.shearStress': 'TXY, TXZ, TYZ', 'result.eqStrain': 'ESTRN', 'result.safety': 'Factor of safety plot', 'result.reaction': 'Result force', 'result.fatigue': 'Fatigue study', 'result.path': 'Stress linearization', 'result.error': 'ERR: energy norm error', 'result.contactTool': 'CP: contact pressure',
      'act.solve': 'Run this study', 'act.params': 'Design study', 'act.meshStudy': 'h-adaptive', 'act.section': 'Section clipping', 'act.library': 'Apply material', 'act.contacts': 'Contact sets, automatic', 'act.guide': 'Study advisor'
    },
    nastran: {
      'analysis.static': 'SOL 101', 'analysis.modal': 'SOL 103', 'analysis.buckling': 'SOL 105', 'analysis.harmonic': 'SOL 108 or 111', 'analysis.random': 'SOL 111 with RANDPS', 'analysis.transient': 'SOL 109 or 112', 'analysis.thermal': 'SOL 153', 'analysis.thermalT': 'SOL 159', 'analysis.topo': 'SOL 200', 'analysis.explicit': 'SOL 700',
      'load.fixed': 'SPC 123456', 'load.disp': 'SPC, enforced motion SPCD', 'load.remoteDisp': 'RBE2 with SPC', 'load.frictionless': 'SPC on the normal direction', 'load.simpleSup': 'SPC 123', 'load.fixedRot': 'SPC 456', 'load.force': 'FORCE', 'load.moment': 'MOMENT', 'load.pressure': 'PLOAD4', 'load.linePressure': 'PLOAD1', 'load.remoteForce': 'FORCE on an RBE3', 'load.gravity': 'GRAV', 'load.accel': 'GRAV or ACCEL', 'load.rotvel': 'RFORCE', 'load.tempLoad': 'TEMP, TEMPD', 'load.bolt': 'Bolt preload, BOLT', 'load.temp': 'SPC temperature', 'load.heatFlux': 'QBDY3', 'load.heatGen': 'QVOL', 'load.convection': 'CONV', 'load.radiation': 'RADBC', 'load.elasticSup': 'CELAS to ground', 'load.initVel': 'TIC',
      'connection.contact': 'BCTABLE, or glued BGSET', 'connection.joint': 'MPC or RJOINT', 'connection.spring': 'CELAS, CBUSH', 'connection.pointMass': 'CONM2', 'connection.beamConn': 'CBAR or CFAST', 'g:materials': 'MAT1', 'g:named': 'Groups', 'g:coords': 'CORD2R, CORD2C', 'meshLocal.size': 'Mesh seed, mesh size', 'mesh.order': 'CTETA(10), CHEXA(20)', 'field.thick': 'PSHELL thickness', 'field.sec': 'PBARL, PBEAML', 'field.large': 'PARAM,LGDISP', 'field.inertiaRelief': 'PARAM,INREL', 'field.zeta': 'TABDMP1', 'field.fMax': 'EIGRL V2', 'field.nModes': 'EIGRL ND', 'field.dt': 'TSTEP',
      'result.deform': 'Total translation', 'result.deformDir': 'T1, T2, T3 translation', 'result.vonMises': 'von Mises stress', 'result.reaction': 'SPCFORCES', 'result.momentR': 'SPC moment', 'result.beamForces': 'CBAR forces, plate forces', 'result.energy': 'ESE', 'result.freqResp': 'XY plot', 'act.solve': 'Analyze', 'act.section': 'Clipping plane', 'act.contacts': 'Automatic connection regions', 'do.fit': 'Autoscale'
    },
    fusion: {
      'analysis.static': 'Static stress', 'analysis.modal': 'Modal frequencies', 'analysis.buckling': 'Structural buckling', 'analysis.thermal': 'Thermal', 'analysis.explicit': 'Event simulation', 'analysis.topo': 'Shape optimization', 'load.fixed': 'Fixed constraint', 'load.frictionless': 'Frictionless constraint', 'load.cylSup': 'Pin constraint', 'load.disp': 'Prescribed displacement', 'load.rotvel': 'Angular velocity', 'load.accel': 'Linear acceleration', 'load.gravity': 'Gravity', 'load.tempLoad': 'Applied temperature', 'load.heatGen': 'Internal heat', 'load.heatFlow': 'Heat source', 'load.bolt': 'Bolt connector',
      'connection.contact': 'Contacts', 'act.contacts': 'Automatic contacts', 'connection.beamConn': 'Bolt connector', 'connection.joint': 'Rigid body connector', 'connection.pointMass': 'Point mass', 'meshLocal.size': 'Local mesh control', 'mesh.size': 'Mesh settings, average element size', 'field.weak': 'Soft springs', 'g:materials': 'Study materials', 'result.deform': 'Displacement, total', 'result.vonMises': 'Stress, von Mises', 'result.principal': '1st and 3rd principal', 'result.reaction': 'Reaction force', 'result.contactTool': 'Contact pressure', 'result.density': 'Load path criticality', 'act.meshStudy': 'Adaptive mesh refinement', 'act.solve': 'Solve study', 'act.section': 'Slice plane', 'act.library': 'Study materials'
    }
  };
  NAMES.nastran['mesh.order'] = 'CTETRA(10), CHEXA(20)';
  sw.known = (id) => (sw.cfg.hints && NAMES[sw.cfg.words] && NAMES[sw.cfg.words][id]) || '';
  sw.knownText = (id) => { const k = sw.known(id); return k ? 'You may know it as ' + k + '.' : ''; };

  /* =====================================================================================
     Extra search words: phrases between commas. The first of several matches on a whole phrase wins
     ===================================================================================== */
  sw.words = {
    'analysis.static': 'linear static, nonlinear static, stress analysis, strength, SOL 101, ANTYPE STATIC, static study', 'analysis.modal': 'eigenfrequency, natural frequencies, resonance, normal modes, SOL 103, frequency study, MODOPT', 'analysis.harmonic': 'frequency sweep, forced response, steady state dynamics, SOL 111, SOL 108, sine vibration, HARMIC', 'analysis.transient': 'implicit dynamics, time domain, shock pulse, SOL 109, SOL 112', 'analysis.explicit': 'drop test, crash test, high speed impact, SOL 700', 'analysis.buckling': 'buckling, critical load, eigenvalue buckling, SOL 105, column, stability', 'analysis.spectrum': 'seismic, earthquake, shock response spectrum, SRS, SPRS', 'analysis.random': 'random vibration, PSD, vibration profile, GRMS', 'analysis.thermal': 'steady state thermal, heat transfer, thermal study, conduction, SOL 153', 'analysis.thermalT': 'transient heat transfer, warm up, cooling, SOL 159', 'analysis.topo': 'lightweighting, shape optimization, topology study, generative, SOL 200',
    'load.fixed': 'fixed geometry, fixed constraint, encastre, all dof, SPC, built in, clamped, anchor, D ALL, fully fixed, constrain', 'load.disp': 'enforced displacement, prescribed displacement, imposed motion, roller, UX UY UZ, SPCD, boundary condition', 'load.remoteDisp': 'RBE2, remote point, coupling, reference point, kinematic coupling, rigid region, CERIG', 'load.frictionless': 'symmetry, symmetry plane, slider, roller, XSYMM, sliding support, DSYM', 'load.compOnly': 'lift off, one way support, rest on ground', 'load.cylSup': 'pinned hole, hinge support, bearing support, pin constraint, fixed hinge', 'load.elasticSup': 'foundation stiffness, soil spring, bed', 'load.simpleSup': 'pinned, immovable, hinged edge', 'load.fixedRot': 'lock rotation, ROTX ROTY ROTZ',
    'load.force': 'point load, concentrated load, CLOAD, nodal force, traction, FORCE, push, pull', 'load.pressure': 'distributed load, surface load, DLOAD, PLOAD4, SF PRES', 'load.hydro': 'water pressure, fluid level, depth, liquid', 'load.linePressure': 'line load, edge load, distributed edge load, PLOAD1', 'load.remoteForce': 'RBE3, offset load, eccentric load, remote load, distributed coupling, lever arm', 'load.bearing': 'pin load, lug load, hole load, bearing pressure', 'load.moment': 'torque, twist, bending moment load, couple', 'load.bolt': 'bolt preload, pretension, PRETS179, bolt tightening, clamp load, bolt torque', 'load.gravity': 'gravity, weight, dead load, GRAV, ACEL, dead weight', 'load.accel': 'g load, inertia load, body force, acceleration', 'load.rotvel': 'centrifugal, OMEGA, rpm, angular velocity, RFORCE, spinning', 'load.rotacc': 'angular acceleration, DOMEGA', 'load.tempLoad': 'thermal load, thermal expansion load, uniform temperature, BFUNIF, temperature change', 'load.baseExc': 'base motion, shaker table, enforced acceleration', 'load.spectrumIn': 'response spectrum curve, design spectrum', 'load.psdIn': 'PSD curve, G squared per hertz, vibration level', 'load.initVel': 'initial velocity, drop height, impact speed', 'load.rigidWall': 'ground plane, RIGIDWALL, floor',
    'load.temp': 'fixed temperature, prescribed temperature, temperature boundary condition', 'load.convection': 'film coefficient, heat transfer coefficient, HTC, cooling air, SFILM', 'load.radiation': 'emissivity, SRADIATE, ambient radiation', 'load.heatFlux': 'surface heat, watts per area, DFLUX, solar', 'load.heatFlow': 'heat power, watts, heat source, heat load', 'load.heatGen': 'volumetric heat, body heat flux, joule heat, power density, BFE HGEN', 'load.insulated': 'adiabatic, no heat',
    'connection.contact': 'tie, bonded, glue, interaction, contact pair, touching parts, friction, CONTA174, surface to surface, no separation, gap, TIE constraint', 'connection.joint': 'hinge, revolute, pin joint, kinematic joint, connector, MPC184, slider joint, ball joint', 'connection.spring': 'damper, dashpot, COMBIN14, CBUSH, CELAS, bushing, stiffness element', 'connection.beamConn': 'bolt as a beam, fastener, weld line, rivet, virtual bolt', 'connection.pointMass': 'lumped mass, MASS21, CONM2, remote mass, added mass, nonstructural mass',
    'meshLocal.size': 'local mesh, mesh control, face sizing, edge sizing, body sizing, seed edges, sphere of influence, local seeds, mesh density', 'meshLocal.method': 'sweep mesh, hex mesh, brick mesh, tet mesh, hex dominant, mapped mesh, multizone', 'meshLocal.refine': 'mesh refinement, refine mesh, split elements, NREFINE', 'meshLocal.contactSize': 'contact mesh, contact sizing, match mesh',
    'mesh.size': 'global mesh size, element size, global seed, ESIZE, mesh size, coarser mesh, finer mesh', 'mesh.order': 'midside nodes, quadratic elements, second order, linear elements, tet10, SOLID187, C3D10', 'mesh.method': 'hexahedra, bricks, all tets', 'mesh.growth': 'inflation, transition, growth rate', 'mesh.capture': 'curvature, capture curvature, proximity',
    'result.deform': 'displacement, total displacement, deflection, USUM, URES, mode shape plot, U magnitude', 'result.deformDir': 'x displacement, UX UY UZ, displacement component, radial displacement, directional displacement', 'result.velocity': 'speed', 'result.vonMises': 'von mises, mises stress, SEQV, VON, equivalent von mises stress, stress plot', 'result.principal': 'max principal stress, first principal, S1, S3, min principal stress, P1', 'result.intensity': 'tresca, SINT', 'result.maxShear': 'max shear', 'result.normalStress': 'bending stress, SX SY SZ, S11, axial stress, hoop stress, radial stress, stress component', 'result.shearStress': 'SXY, S12, shear stress component', 'result.eqStrain': 'von mises strain, ESTRN, strain plot', 'result.plasticStrain': 'PEEQ, permanent strain, yielding, plastic strain, EPPL', 'result.energy': 'strain energy density, SENE', 'result.error': 'mesh quality of result, energy error, SERR, discretization error', 'result.safety': 'factor of safety, FOS, margin of safety, safety margin, reserve factor, utilization', 'result.fatigue': 'fatigue life, cycles to failure, damage, endurance, durability, SN', 'result.contactTool': 'contact pressure, contact status, gap, penetration, CPRESS, sliding distance', 'result.density': 'topology density, optimized shape', 'result.beamForces': 'bending moment diagram, shear force diagram, axial force, SFD BMD, SMISC, section forces, member forces', 'result.reaction': 'reaction force, support force, RF, FSUM, PRRSOL, SPCFORCES, reactions', 'result.momentR': 'reaction moment, RM', 'result.heatReaction': 'heat balance', 'result.probe': 'point value, nodal value, stress at a point, displacement at a point, value at location', 'result.freqResp': 'bode plot, FRF, amplitude versus frequency, transfer function', 'result.history': 'time history plot, XY data, value over time, load displacement curve', 'result.path': 'stress along a line, path plot, linearized stress, membrane plus bending, PDEF, stress classification line, SCL, ASME', 'result.custom': 'user defined result, formula, equation, calculated field, ETABLE', 'result.temperature': 'temperature plot, NT11, hot spot', 'result.heatFluxR': 'heat flux plot, HFL', 'result.vectorPrin': 'stress vectors, load path',
    'field.large': 'nonlinear geometry, NLGEOM, geometric nonlinearity, large displacement, large rotation, follower load, LGDISP', 'field.steps': 'load steps, number of steps, load sequence, step', 'field.sub0': 'initial substeps, NSUBST, increments, initial increment, time step', 'field.autoSub': 'automatic time stepping, AUTOTS, bisection', 'field.weak': 'soft springs, rigid body motion, underconstrained, unconstrained', 'field.inertiaRelief': 'IRLF, free free, unsupported, INREL', 'field.stabil': 'STABILIZE, stabilisation', 'field.solver': 'direct solver, iterative solver, PCG, sparse, EQSLV', 'field.tolF': 'convergence criteria, CNVTOL, residual', 'field.maxIt': 'NEQIT, equilibrium iterations', 'field.lineSearch': 'LNSRCH', 'field.nModes': 'number of modes, max modes, MODOPT, EIGRL', 'field.fMin': 'frequency range', 'field.fMax': 'frequency range, highest frequency', 'field.zeta': 'damping, modal damping, DMPRAT', 'field.dt': 'time step, DELTIM, increment size', 'field.tEnd': 'end time, duration, TIME', 'field.massScale': 'mass scaling, time step size', 'field.exclude': 'non-design region, preserve region', 'field.keep': 'volume fraction, mass target',
    'material.E': 'elastic modulus, youngs modulus, stiffness of material, MP EX, elastic', 'material.nu': 'poisson, PRXY', 'material.rho': 'density, DENS, mass density', 'material.alpha': 'CTE, coefficient of thermal expansion, ALPX', 'material.k': 'conductivity, KXX', 'material.cp': 'specific heat, C', 'material.Sy': 'yield, yield stress', 'material.Su': 'UTS, tensile strength', 'material.plastic': 'plasticity, stress strain curve, bilinear, multilinear, nonlinear material, TB BISO, elastic plastic, metal plasticity', 'material.hyper': 'rubber, mooney rivlin, neo hookean, ogden, elastomer, hyperelastic', 'material.sn': 'SN curve, S-N data, fatigue curve', 'material.ortho': 'composite, orthotropic, wood, anisotropic', 'material.zetaM': 'material damping', 'material.failStrain': 'element erosion, failure strain',
    'part.thick': 'shell thickness, plate thickness, PSHELL, wall thickness, real constant', 'part.sec': 'beam section, cross section, beam profile, SECTYPE, PBAR, section properties', 'part.mat': 'assign material, material assignment, apply material', 'part.flat': 'plane stress, plane strain, axisymmetric, 2D analysis', 'part.shellOff': 'shell offset, SECOFFSET', 'part.stiffness': 'rigid body, rigid part', 'part.Tref': 'reference temperature, stress free temperature, environment temperature', 'contact.type': 'frictional contact, bonded contact, frictionless contact, contact type', 'contact.mu': 'friction coefficient', 'contact.pinball': 'pinball region, PINB, search radius', 'contact.offBy': 'interference fit, press fit, shrink fit, overlap', 'contact.kn': 'contact stiffness, FKN, normal stiffness', 'contact.form': 'augmented lagrange, penalty, contact algorithm',
    'act.solve': 'run, submit job, run study, start solver, calculate, SOLVE, analyze', 'act.mesh': 'generate mesh, create mesh, mesh part, VMESH, make mesh, remesh, update mesh', 'act.contacts': 'automatic contact, create automatic connections, find contact pairs, contact detection, connection group', 'act.meshStudy': 'mesh convergence, mesh independence, convergence study, h-adaptive', 'act.params': 'design points, parametric study, design study, DOE, what if, sensitivity, optimization, sweep a dimension', 'act.library': 'engineering data, material database, steel, aluminum, material library, titanium, add material', 'act.named': 'named selection, node set, surface set, component, group, CM', 'act.coord': 'coordinate system, local axes, CSYS, cylindrical coordinate system, LOCAL, datum', 'act.report': 'generate report, print, document results, pdf', 'act.export': 'export results, export mesh, write input file, save results, CDWRITE, save as', 'act.open': 'import geometry, import CAD, open file, import mesh, STEP file, IGES, attach geometry, external model, open project', 'act.section': 'section plane, section view, view cut, clip, look inside, cross section view, slice', 'act.compare': 'side by side, multiple viewports, compare results', 'act.examples': 'tutorials, sample files, demo', 'act.commands': 'APDL, commands, script, macro, command line, python, snippet, journal',
    'do.fit': 'zoom to fit, fit all, autoscale, zoom all, auto-fit view, zoom extents', 'do.fitPicked': 'zoom to selection, zoom selected', 'do.iso': 'isometric view, ISO, home view, default view, trimetric', 'do.normalTo': 'normal to, look at, look at face, view normal', 'do.back': 'previous view, undo view', 'do.xp': 'right view, side view', 'do.xm': 'left view', 'do.yp': 'back view, top', 'do.ym': 'front view, bottom', 'do.zp': 'top view, plan view, front', 'do.zm': 'bottom view, back', 'do.hide': 'hide body, hide part, visibility, blank', 'do.hideOthers': 'isolate, hide all other bodies, show only', 'do.showAll': 'show all bodies, unhide, show hidden, make all visible', 'do.face': 'face selection, face filter, surface selection, select faces', 'do.edge': 'edge selection, edge filter, line selection, select edges', 'do.vertex': 'vertex selection, point selection, select vertices, select nodes', 'do.body': 'body selection, select bodies, part selection', 'do.selectAll': 'select all', 'do.sameSize': 'select similar, same size faces', 'do.chain': 'extend to limits, tangent faces, select tangency, by angle, fillet chain', 'do.touching': 'extend to adjacent, neighbouring faces, adjacent faces', 'do.probe': 'probe, query values, read value at node, probe values, pick value', 'do.extremes': 'max min labels, maximum label, minimum label, show max, max and min', 'do.play': 'animate, animation, play mode shape, movie', 'do.undo': 'undo', 'do.redo': 'redo', 'do.duplicate': 'duplicate, copy item', 'do.rename': 'rename', 'do.remove': 'delete, remove', 'do.save': 'save, save project, archive', 'do.prefs': 'options, settings, mouse buttons, keyboard shortcuts, customize, hotkeys, zoom direction, preferences', 'do.copy': 'copy load, copy boundary condition',
    'shape.box': 'cube, block, brick, rectangle solid', 'shape.cyl': 'rod, shaft, bar', 'shape.tube': 'pipe, hollow cylinder', 'shape.beamLine': 'line body, beam element, BEAM188, frame member', 'shape.sheet': 'shell, plate, midsurface, surface body, SHELL181', 'shape.extrude': 'sketch, profile, extrude', 'shape.revolve': 'revolve, lathe, axisymmetric solid', 'shape.frame': 'truss, space frame'
  };
  const setD = (k, v) => { A.display[k] = v; app.pref('display', Object.assign({}, A.display, { probe: undefined })); A.stage.refresh(); }, partOf = () => { const n = A.primary(); return n && n.group === 'part' ? n.id : (app.doc.parts.find((p) => !p.suppressed) || {}).id; };
  const needPart = (fn) => () => { const id = partOf(); if (!id) return app.say('Add a shape or open a file first.'); fn(id); };
  /* jobs that are neither an object nor a key: {id, label, d, words, icon, fn} */
  sw.tasks = () => [
    ['act.bring', 'Bring your work', 'Steps for getting a model out of another tool and into this one', 'import from ansys, import from abaqus, nastran deck, bdf, cdb, inp, migrate, switch, convert model, dat', 'download', () => sw.bring()],
    ['act.guide', 'Solve a first part, step by step', 'Six short steps on the real screen', 'tutorial, getting started, walkthrough, learn, wizard, first analysis', 'play', () => sw.guide.start()],
    ['act.scale', 'Deformation scale', 'True scale, automatic, or larger', 'true scale, exaggerate, displacement scale, DSCALE, scale factor, deformed shape, undeformed', 'deform', () => A.stage.scaleMenu()],
    ['act.legend', 'Color range of the legend', 'Set the top and bottom of the color scale', 'legend, contour range, contour options, CONTOUR, min max limits, color scale, legend limits', 'layers', () => { const n = A.primary(); if (!n || n.group !== 'result') return app.say('Select a result first. Its color range is in Settings.'); A.drawer('details'); const e = [...document.querySelectorAll('.p-details h3')].find((x) => /range/.test(x.textContent)); if (e) e.scrollIntoView(); }],
    ['act.lines', A.display.edges ? 'Hide mesh lines on results' : 'Show mesh lines on results', 'Element edges over the colors', 'show elements, element edges, wireframe, mesh lines, edges on contour', 'mesh', () => setD('edges', !A.display.edges)],
    ['act.smooth', A.display.style === 'smooth' ? 'Colors in bands' : 'Smooth colors', 'How the contour is drawn', 'smooth contours, banded, isolines, contour plot, rendering', 'layers', () => setD('style', A.display.style === 'smooth' ? 'bands' : 'smooth')],
    ['act.symbols', A.display.symbols ? 'Hide load symbols' : 'Show load symbols', 'Arrows and marks for loads and supports', 'load arrows, boundary condition symbols, annotations, hide arrows', 'force', () => setD('symbols', !A.display.symbols)],
    ['act.picture', 'Save a picture', 'The 3D view as a PNG file', 'screenshot, image, capture, save image, export picture, png', 'camera', () => A.stage.save()],
    ['act.messages', 'Messages', 'Warnings, errors and what the solver said', 'solver output, log, error messages, warnings, job diagnostics, out file, message file', 'info', () => A.showDock('messages')],
    ['act.converge', 'Convergence chart', 'Residuals while a nonlinear solve runs', 'force convergence, residual plot, newton raphson, solution monitor, job monitor, not converging', 'chart', () => { const a = A.current(); if (a) A.select('sol:' + a.id); A.showDock('chart'); }],
    ['act.mass', 'Mass and size of the parts', 'Mass, volume and the total', 'mass properties, weight of part, volume, center of gravity, total mass', 'geometry', () => { A.select('g:geometry'); A.drawer('details'); }],
    ['act.measure', 'Measure', 'Pick an edge for its length, or two corners for the distance', 'measure distance, dimension, length of edge, face area, radius', 'edge', () => { A.stage.kind('vertex'); app.say('Click one corner, then hold Ctrl and click another. The distance shows under the model.'); }],
    ['act.off', 'Turn the selected item off', 'It stays in the outline but is ignored', 'suppress, deactivate, disable, unsuppress, exclude, skip', 'off', () => A.toggleOff(A.sel)],
    ['act.move', 'Move or turn a part', 'Position and angle of the part', 'translate, rotate part, reposition, transform, move body', 'solid', needPart((id) => { A.select(id); A.drawer('details'); })],
    ['act.joinTherm', 'Send temperatures into a stress analysis', 'Links a thermal analysis to a static one', 'thermal stress, coupled, thermo-mechanical, sequentially coupled, import temperature, imported body temperature, LDREAD', 'thermal', () => sw.linkTo('static', 'thermal')],
    ['act.prestress', 'Modal or buckling from a loaded state', 'Links a static analysis so its stress counts', 'prestressed modal, stress stiffening, pre-stress, spin softening, PSTRES', 'modal', () => sw.linkTo('modal', 'static')],
    ['act.units', 'Units', 'The project’s own units', 'unit system, metric, imperial, inches, UNITS, change units, psi', 'gear', () => sw.prefs('units')],
    ['act.new', 'New project', 'Start from nothing', 'new model, new file, clear, start over', 'file', () => A.files.fresh()],
    ['act.warnings', 'Check the setup', 'What still needs input before solving', 'data check, check model, missing input, model check, validate', 'info', () => { const a = A.current(), p = a ? A.problems(a) : []; if (!a) return app.say('Add an analysis first.'); if (p.length) { A.select(p[0].id); app.say(p[0].text, 'bad'); } else app.say(a.name + ' has everything it needs.', 'ok'); }],
    ...(TR.speedTest ? [['act.speed', 'Speed test', 'One core, all cores and the graphics card', 'benchmark, cores, GPU, processors, parallel, distributed', 'chart', () => sw.speed()]] : [])
  ].map(([id, label, d, words, icon, fn]) => ({ id, label, d, words, icon, fn, w: 'Action' }));
  /* a later analysis that takes something from an earlier one; makes it when it isn't there */
  sw.linkTo = function (type, from) {
    const src = app.doc.analyses.find((a) => a.type === from); if (!src) return app.say('Add a ' + S.analysis[from].label.toLowerCase() + ' analysis first.', 'info', { action: 'Add it', onAction: () => A.addAnalysis(from) });
    const have = app.doc.analyses.find((a) => a.type === type && a !== src), id = have ? have.id : A.addAnalysis(type); A.link(id, src.id); A.select(id); app.say(app.doc.analyses.find((a) => a.id === id).name + ' now starts from ' + src.name + '.', 'ok');
  };

  /* matching: every word has to be found, a whole phrase counts most */
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[’'`]/g, '').replace(/[^a-z0-9+]+/g, ' ').trim(), STOP = new Set('a an the of to in on for with my how do i is at and or by this'.split(' '));
  const stem = (w) => (w.length > 4 ? w.replace(/(ies|es|s|ing)$/, '') : w);
  sw.query = (t) => { const all = norm(t).split(' ').filter(Boolean), w = all.filter((x) => !STOP.has(x)); return { text: all.join(' '), words: w.length ? w : all }; };
  sw.prepare = (e) => { const name = sw.known(e.id), extra = sw.words[e.id] || ''; e.known = name; e.n = norm(e.label); e.ph = [...(e.words || '').split(','), ...extra.split(','), ...name.split(',')].map(norm).filter(Boolean); e.nk = norm(name); e.bag = ' ' + e.ph.join(' ') + ' '; e.nd = ' ' + norm(e.d) + ' '; return e; };
  sw.score = function (e, q) {
    let s = 0; const l = ' ' + e.n + ' ';
    if (e.n === q.text) s += 120; else if (e.nk === q.text) s += 110; else if (e.ph.includes(q.text)) s += 90; else if (e.n.startsWith(q.text)) s += 60; else if (e.ph.some((p) => p.startsWith(q.text))) s += 40; else if (l.includes(' ' + q.text)) s += 30; else if (e.bag.includes(' ' + q.text)) s += 25;
    for (const w of q.words) { const t = stem(w), r = l.includes(' ' + w + ' ') ? 14 : l.includes(' ' + t) ? 10 : e.bag.includes(' ' + w + ' ') ? 9 : e.bag.includes(' ' + t) ? 7 : l.includes(t) ? 5 : e.nd.includes(' ' + t) ? 3 : e.bag.includes(t) && t.length > 2 ? 2 : -1; if (r < 0) return -1; s += r; }
    return s + (e.w === 'Action' ? 2 : 0) + (e.here ? 6 : 0);
  };

  /* =====================================================================================
     First start: one question, then what was set. A card beside the model, never in the way of it
     ===================================================================================== */
  const row = (label, ...ctl) => h('div', { class: 'field' }, h('span', { class: 'lab' }, label), h('div', { class: 'ctl' }, ctl));
  const unitPick = () => ui.select({ label: 'Units', options: TR.unitSystems.map((u) => [u.id, u.label]), value: sw.cfg.units || app.doc.units, onChange: (v) => { sw.set('units', v); app.setUnits(v); } });
  const choices = (onPick) => h('div', { class: 'hello-choices' }, Object.entries(PRESETS).map(([id, p]) => h('button', { type: 'button', class: 'btn', 'data-id': id, 'aria-pressed': String(sw.cfg.from === id), on: { click: () => onPick(id) } }, p.label)));
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  sw.welcome = function () {
    if (document.querySelector('.hello')) return;
    const el = h('section', { class: 'hello', role: 'region', 'aria-label': 'What have you used before?' }), close = () => { app.pref('welcomed', true); el.remove(); };
    const after = (id) => {
      const rows = [['Turn', 'Drag with ' + sw.mouseText('rotate')], ['Slide', 'Drag with ' + sw.mouseText('pan')], ['Zoom', sw.cfg.mouse.zoom ? 'The wheel, or drag with ' + sw.mouseText('zoom') : 'The wheel'], ['Fit', sw.keyText('fit')], ['Solve', sw.keyText('solve')], ['Settings', sw.cfg.side === 'under' ? 'Under the outline' : 'On the right']];
      el.replaceChildren(h('h2', null, id === 'none' ? 'Cribwork’s own ways are set' : 'Set up like ' + PRESETS[id].label), h('dl', { class: 'hello-set' }, rows.flatMap(([a, b]) => [h('dt', null, a), h('dd', null, b)]), h('dt', null, 'Units'), h('dd', null, unitPick())),
        h('div', { class: 'hello-foot' }, ui.button({ label: 'Solve a first part', kind: 'primary', title: 'Six short steps', onClick: () => { close(); sw.guide.start(); } }), ui.button({ label: 'Bring your work', onClick: () => { close(); sw.bring(); } }), ui.button({ label: 'Change these', onClick: () => { close(); sw.prefs(); } }), h('span', { class: 'grow' }), ui.button({ label: 'Done', kind: 'quiet', onClick: close })));
      el.querySelector('.primary').focus({ preventScroll: true });
    };
    el.append(h('h2', null, 'What have you used before?'), h('p', { class: 'muted' }, 'The mouse, keys and panels will work the way you are used to. Change any of it later in Preferences.'), choices((id) => { sw.use(id); app.pref('welcomed', true); after(id); }), h('div', { class: 'hello-foot' }, h('span', { class: 'grow' }), ui.button({ label: 'Skip', kind: 'quiet', onClick: close })));
    document.body.append(el);
  };

  /* =====================================================================================
     Preferences
     ===================================================================================== */
  const DRAGS = ['M', 'C+M', 'S+M', 'A+M', 'C+S+M', 'R', 'C+R', 'S+R', 'A+R', 'C+A+L', 'C+A+M', 'C+A+R'];
  const dragName = (c) => cap(comboText(c).replace(' and the ', ' + ').replace(/^the /, ''));
  sw.prefs = function (at) {
    if (document.querySelector('.prefs')) return; const box = h('div', { class: 'prefs' }); let speed = null;
    const sec = (id, title, ...kids) => h('section', { 'data-sec': id }, h('h3', null, title), kids);
    const paint = () => {
      const c = sw.cfg, setMouse = (k, v) => { const m = { ...c.mouse, [k]: v }; for (const q in m) if (q !== k && v && m[q] === v) m[q] = ''; sw.set('mouse', m); paint(); }, top = box.parentElement ? box.parentElement.scrollTop : 0;
      const mouse = (k, label, none) => row(label, ui.select({ label, options: [['', none], ...DRAGS.map((d) => [d, dragName(d)])], value: c.mouse[k], onChange: (v) => setMouse(k, v) }));
      box.replaceChildren(
        sec('before', 'What you used before', h('p', { class: 'muted' }, 'Choosing one sets everything below. Then change single settings as you like.'), choices((id) => { sw.use(id); app.pref('welcomed', true); paint(); })),
        sec('mouse', 'Mouse', h('div', { class: 'fields' }, mouse('rotate', 'Turn the model', 'Middle or right button'), mouse('pan', 'Slide the view', 'Shift + middle or right button'), mouse('zoom', 'Zoom by dragging', 'Off, use the wheel'), mouse('box', 'Zoom to a box', 'Off'), row('Wheel, rolled away from you', ui.segmented({ label: 'Wheel direction', options: [['in', 'Zooms in'], ['out', 'Zooms out']], value: c.wheel, onChange: (v) => sw.set('wheel', v) })), row('Up in the standard views', ui.segmented({ label: 'Up in the standard views', options: [['z', 'Z'], ['y', 'Y']], value: c.up, onChange: (v) => { sw.set('up', v); if (st()) st().view('iso'); } })), row('Hold F2, F3 or F4 and drag to slide, zoom or turn', h('span', { class: 'fix' }, ui.toggle({ label: 'Hold F2, F3 or F4 and drag', value: c.held, onChange: (v) => sw.set('held', v) })))), h('p', { class: 'faint' }, 'A plain right click always opens the menu, and a left click always picks.')),
        sec('panels', 'Panels, units and hints', h('div', { class: 'fields' }, row('Settings panel', ui.segmented({ label: 'Settings panel', options: [['under', 'Under the outline'], ['right', 'On the right']], value: c.side, onChange: (v) => sw.set('side', v) })), row('Panel sizes', ui.button({ label: 'Back to normal', onClick: () => A.resetPanels() })), row('Units, also for new projects', unitPick()),
          row('Show the names I know', ui.select({ label: 'Names from', options: [['', 'Off'], ...Object.entries(PRESETS).filter(([id]) => NAMES[id]).map(([id, p]) => [id, p.label])], value: c.hints ? c.words : '', onChange: (v) => { sw.cfg.hints = !!v; sw.set('words', v); } })))),
        sec('keys', 'Keys', h('p', { class: 'muted' }, 'Click a key, then press the new one. ' + (Object.values(c.keys).flat().some((k) => /^Ctrl\+\d$/.test(k)) ? 'In a browser tab, Ctrl with a digit may stay with the browser.' : '')), keyTable(paint), h('div', { class: 'row', style: 'margin-top:10px' }, ui.button({ label: 'Set all keys back', onClick: () => { sw.set('keys', c.from ? clone(PRESETS[c.from].keys || {}) : {}); paint(); } }))));
      if (TR.speedTest) box.append(sec('speed', 'Speed of this computer', (speed = speed || speedBox()).el));
      if (box.parentElement) box.parentElement.scrollTop = top;
    };
    paint(); ui.dialog({ title: 'Preferences', body: box, actions: [{ label: 'Done', kind: 'primary' }], onClose: () => speed && speed.stop() }); const s = at && box.querySelector('[data-sec="' + ({ units: 'panels' }[at] || at) + '"]'); if (s) s.scrollIntoView();
  };
  function keyTable(redraw) {
    const groups = {}; for (const a of ACTIONS) (groups[a.group] = groups[a.group] || []).push(a);
    return h('table', { class: 'keys' }, h('tbody', null, Object.entries(groups).flatMap(([g, l]) => [h('tr', null, h('th', { colspan: 2 }, g)), ...l.map((a) => h('tr', null, h('td', null, a.label), h('td', null, h('button', { type: 'button', class: 'key', 'data-key': a.id, 'aria-label': 'Change the key for ' + a.label, on: { click: (e) => capture(e.currentTarget, a, redraw) } }, sw.keysText(a.id) || 'none'))))])));
  }
  function capture(b, a, redraw) { // the next key press becomes the key; one key can't do two jobs
    b.textContent = 'Press a key'; b.classList.add('capturing');
    const end = () => { removeEventListener('keydown', on, true); removeEventListener('pointerdown', end, true); b.classList.remove('capturing'); redraw(); };
    const on = (e) => {
      e.preventDefault(); e.stopPropagation(); if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return; const c = combo(e); if (c === 'Escape') return end();
      const keys = { ...sw.cfg.keys }; let was = null; for (const x of ACTIONS) if (x !== a && keysOf(x.id).includes(c)) { keys[x.id] = keysOf(x.id).filter((k) => k !== c); was = x; }
      keys[a.id] = [c]; sw.set('keys', keys); end(); if (was) app.say(pretty(c) + ' was “' + was.label + '” before.');
    };
    addEventListener('keydown', on, true); setTimeout(() => addEventListener('pointerdown', end, true));
  }
  /* The test itself is js/speed.js, run in a worker of its own so that Stop is instant and solved results stay. It uses the block of the old test and bigger ones, to show where the card starts to win */
  if (!TR.speedTest) TR.speedTest = (progress) => app.aside('speed', { opts: { tests: ['iterative'], mid: null, big: true, huge: true, software: false } }, progress);
  /* {el, stop()}: a button, then the bars as they come in. The last result is kept and shown again with its date */
  function speedBox() {
    const out = h('div', { class: 'speed' }), say = h('span', { class: 'muted', role: 'status' }), bar = ui.progress(); let job = null, rows = [], gone = false;
    const show = (r, o) => out.replaceChildren(speedBars(r, o)), idle = () => { job = null; go.hidden = false; stop.hidden = bar.hidden = true; say.textContent = ''; };
    const go = ui.button({ label: 'Test the speed', icon: 'play', kind: 'primary', onClick: async () => {
      if (app.job) { say.textContent = 'A solve is running. Wait for it or stop it first, so both get a fair time.'; return; }
      go.hidden = true; stop.hidden = bar.hidden = false; rows = []; bar.set(0); say.textContent = 'Starting'; out.replaceChildren(); stop.focus({ preventScroll: true }); el.scrollIntoView({ block: 'start' });
      try {
        job = TR.speedTest((p) => { bar.set(p.pct); if (p.text) say.textContent = p.text; if (p.rows && p.rows.length !== rows.length) { const first = !rows.length; rows = p.rows; show({ rows }, { live: true }); if (first) el.scrollIntoView({ block: 'start' }); } });
        const r = await job, keep = { rows: r.rows, card: r.card, info: r.info, at: Date.now() }; app.pref('speed', keep); show(keep);
      } catch (e) { if (gone) return; if (e.cancelled) { if (rows.length) show({ rows }, { stopped: true }); else out.replaceChildren(h('p', { class: 'muted' }, 'Stopped.')); } else out.replaceChildren(h('p', { class: 'err' }, e.message)); }
      const had = document.activeElement === stop; idle(); if (had) go.focus({ preventScroll: true });
    } }), stop = ui.button({ label: 'Stop', icon: 'stop', onClick: () => job && job.cancel && job.cancel() });
    idle(); const old = app.pref('speed'); if (old && Array.isArray(old.rows)) try { show(old); } catch (e) { /* kept by another version */ }
    const el = h('div', null, h('p', { class: 'muted' }, 'Solves the same block with every engine this computer has, small to large, and Automatic learns from the times. It takes about a minute and keeps the computer busy.'), h('div', { class: 'speed-go' }, go, stop, say), bar, out); return { el, stop() { gone = true; if (job && job.cancel) job.cancel(); } };
  }
  sw.speed = function () { if (document.querySelector('.speed')) return; const b = speedBox(); ui.dialog({ title: 'Speed of this computer', body: b.el, actions: [{ label: 'Done' }], onClose: b.stop }); };
  /* one group of bars for each size; seconds, so shorter is quicker. r = what js/speed.js gives, o = {live, stopped} while there is no full result */
  const speedBars = (sw.speedBars = function (r, o) {
    o = o || {}; const T = TR.pace, card = r.card || {}, native = r.rows.some((x) => x.engine === 'native'), sizes = [...new Set(r.rows.map((x) => x.eqs))], secs = (v) => v.toFixed(v < 10 ? 2 : 1) + ' s', brief = (t) => (/memory|too large|binding/i.test(t) ? 'didn’t fit' : 'didn’t finish');
    const label = (x) => ({ wasm: 'One core', native: x.threads > 2 ? 'All ' + x.threads + ' cores' : x.threads === 2 ? 'Both cores' : 'Desktop engine, one core', gpu: 'Graphics card' })[x.engine], split = (x) => x.engine === 'gpu' && x.seconds && x.prep > 0.02 * x.seconds;
    const line = (x, most) => {
      const w = (v) => 'width:' + Math.max(0.6, (100 * v) / most) + '%', k = x.speedup, note = !x.seconds ? x.note : k && x.engine !== 'wasm' ? (k >= 1.05 ? T.times(k) + ' faster than one core' : k > 0.95 ? 'as fast as one core' : T.times(1 / k) + ' slower than one core') : '';
      return h('div', { class: 'speed-row', title: x.seconds ? label(x) + ': ' + secs(x.seconds) + (x.iters ? ', ' + x.iters + ' iterations' : '') : x.note }, h('span', null, label(x)),
        h('span', { class: 'speed-bar' }, !x.seconds ? null : split(x) ? [h('i', { class: 'prep', style: w(x.prep) }), h('i', { style: w(x.seconds - x.prep) })] : h('i', { style: w(x.seconds) })), h('b', null, x.seconds ? secs(x.seconds) : x.skipped ? 'left out' : brief(x.note)),
        note || split(x) ? h('span', { class: 'speed-note' }, x.seconds && !x.ok ? 'The answer was off, so don’t rely on this one. ' : null, note, split(x) ? h('span', { class: 'speed-split' }, h('span', { class: 'prep' }, secs(x.prep) + ' preparing'), h('span', null, secs(x.seconds - x.prep) + ' solving')) : null) : null);
    };
    const groups = sizes.map((n) => { const l = r.rows.filter((x) => x.eqs === n && x.test === 'iterative'), most = Math.max(...l.map((x) => x.seconds || 0)) || 1; return h('section', { class: 'speed-size' }, h('h4', null, n.toLocaleString('en-US') + ' equations'), l.map((x) => line(x, most))); });
    if (o.live || o.stopped) return h('div', null, groups, o.stopped ? h('p', { class: 'muted' }, 'Stopped before the end. Automatic didn’t learn from this run.') : null);
    const has = !!card.ok && !card.software, say = T.verdict(app.pref('pace'), { native, card: has }), win = /Win/.test(navigator.platform || '');
    return h('div', null, h('p', { class: 'faint' }, 'Seconds for one load. A shorter bar is quicker.' + (r.at ? ' Tested ' + new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + '.' : '')), groups,
      say ? h('p', { class: 'speed-say' }, say) : null,
      has ? h('p', { class: 'muted' }, 'The graphics card that answered: ' + T.cardName(card) + '.') : h('p', { class: 'muted' }, card.software ? 'No graphics card answered, only a software stand-in, which was left out.' : 'No graphics card answered.' + (native ? '' : ' Some browsers don’t let web pages use it for calculations.')),
      has && T.builtIn(card) ? h('div', { class: 'note warn' }, 'This looks like the chip built into the processor, not a separate card. If this computer has one, ' + (win ? 'open Windows Settings, System, Display, Graphics, choose this program, and set it to High performance. Then start it again.' : 'choose it for this program in the system’s graphics settings and start it again.')) : null,
      h('p', { class: 'faint' }, (has ? 'The graphics card ran a small model first, so the one-time building of its programs isn’t counted. ' : '') + (native ? '' : 'The desktop app uses every core; a browser page gets one.')));
  });

  /* =====================================================================================
     Bring your work: how to get a file out of each package, then what came across
     ===================================================================================== */
  const BRING = {
    mechanical: { label: 'Ansys Mechanical', gets: 'Mesh, materials, supports, loads and analysis settings.', steps: ['In the outline, select the Solution folder of the analysis you want.', 'On the Solution tab, in the Tools group, choose Write Input File and save it. A name ending in .dat or .inp is fine.', 'Drop that file here. Do the same for each analysis.'], more: 'To keep the CAD shape as well, export the geometry as STEP and open that instead. Shapes from an input file are rebuilt from the mesh.' },
    abaqus: { label: 'Abaqus', gets: 'Mesh, sets, materials, sections, boundary conditions, loads and static or frequency steps.', steps: ['In the Job module, open the Job Manager and select your job.', 'Choose Write Input. The .inp file lands in the work directory.', 'Drop the .inp file here. If it includes other files, drop those too.'] },
    solidworks: { label: 'SolidWorks Simulation', gets: 'The CAD shape. Supports and loads come only with a Nastran file.', steps: ['Save the part or assembly as STEP, with Save As.', 'Drop the .step file here and add supports and loads again; it takes a few clicks.', 'If your version can export a study in Nastran form, drop that .nas file instead and the mesh, supports and loads come too.'] },
    nastran: { label: 'Nastran with Femap or Patran', gets: 'Mesh, properties, materials, SPC and load sets, and static or normal modes cases.', steps: ['From Femap, export the analysis model as a Nastran file. From Patran, run the Analysis form with the method that only writes the deck.', 'You get a .nas, .dat or .bdf text file. A deck you already run is just as good.', 'Drop it here, together with any files it includes.'] },
    fusion: { label: 'Fusion or Inventor', gets: 'The CAD shape. Inventor Nastran users can bring the whole model.', steps: ['Export the design as STEP.', 'Drop the .step file here, then add materials, supports and loads.', 'With Inventor Nastran, the .nas file it writes when it solves can be dropped here instead.'] },
    none: { label: 'Another package', gets: 'Whatever the file holds.', steps: ['Look for a Nastran, Abaqus or LS-DYNA style text deck in its export list; those carry loads as well as the mesh.', 'Otherwise export STEP for the shape, or Gmsh, VTK or UNV for a mesh.', 'Drop the file here.'] }
  };
  sw.bringPage = function () {
    const box = h('div', { class: 'bring' }); let k = sw.cfg.from || 'mechanical';
    const paint = () => {
      const b = BRING[k]; box.replaceChildren(h('h3', null, 'Bring your work'), h('p', null, 'Export once from the tool you know, drop the file here, and carry on. Your own files stay on this computer.'), row('Coming from', ui.select({ label: 'Coming from', options: Object.entries(BRING).map(([id, x]) => [id, x.label]), value: k, onChange: (v) => { k = v; paint(); } })),
        h('ol', { class: 'steps' }, b.steps.map((t) => h('li', null, t))), h('p', { class: 'muted' }, 'Comes across: ' + b.gets), b.more ? h('p', { class: 'muted' }, b.more) : null, h('div', { class: 'dropbox' }, h('span', null, 'Drop the file anywhere on this window'), ui.button({ label: 'Choose a file', kind: 'primary', icon: 'open', onClick: () => A.files.open() })), h('p', { class: 'faint' }, 'You get a list of what came across and what didn’t, with the reason for each.'));
    }; paint(); return [box];
  };
  sw.bring = () => A.help('bring');
  /* r as the readers return it: {doc?, parts?, summary?, issues?, warnings?, format} */
  const DECKS = new Set(['apdl', 'abaqus', 'nastran', 'k']);
  sw.arrived = function (name, r) {
    if (!r || !(DECKS.has(r.format) || (r.issues && r.issues.length))) return null; if (A.closeHelp) A.closeHelp();
    const d = r.doc || app.doc, s = r.summary || {}, n = (x, one, many) => (x === 1 ? '1 ' + one : x.toLocaleString('en-US') + ' ' + many), loads = d.analyses.flatMap((a) => a.loads), isSup = (l) => S.load[l.kind] && S.load[l.kind].group === 'Supports';
    const parts = r.doc ? d.parts.length : (r.parts || []).length, got = [n(parts, 'part', 'parts'), s.elements ? n(s.elements, 'element', 'elements') : null, s.nodes ? n(s.nodes, 'node', 'nodes') : null, ...(r.doc ? [n(d.materials.length, 'material', 'materials'), d.connections.length ? n(d.connections.length, 'connection', 'connections') : null, d.named.length ? n(d.named.length, 'named selection', 'named selections') : null, d.coords.length ? n(d.coords.length, 'coordinate system', 'coordinate systems') : null, n(d.analyses.length, 'analysis', 'analyses'), n(loads.filter(isSup).length, 'support', 'supports'), n(loads.filter((l) => !isSup(l)).length, 'load', 'loads')] : [])].filter(Boolean);
    const issues = r.issues || [], group = (lv) => { const m = new Map(); for (const i of issues) if (lv.includes(i.level)) { const g = m.get(i.why) || { why: i.why, n: 0, at: [] }; g.n++; if (g.at.length < 3) g.at.push(i); m.set(i.why, g); } return [...m.values()].sort((a, b) => b.n - a.n); };
    const list = (title, g, mark) => (g.length ? [h('h3', null, title), h('ul', { class: 'got ' + mark }, g.map((x) => h('li', null, h('span', null, cap(x.why), x.n > 1 ? h('span', { class: 'faint' }, ', ' + x.n + ' times') : null), x.at[0] && x.at[0].text ? h('code', null, x.at.map((i) => (i.line ? i.line + ': ' : '') + i.text.slice(0, 70)).join('\n')) : null)))] : []);
    const left = group(['skipped']), diff = group(['changed']), notes = group(['note']), said = issues.map((i) => i.why).filter(Boolean), warn = (r.warnings || []).filter((w) => !said.some((x) => w.includes(x)) && !(issues.length && /listed with the reason/.test(w))).map((why) => ({ why, n: 1, at: [] }));
    const text = () => [name, '', 'Came across: ' + got.join(', '), '', ...issues.map((i) => [i.level, i.line || '', i.why, i.text || ''].join('\t')), ...warn.map((w) => 'note\t\t' + w.why)].join('\r\n');
    const dl = ui.dialog({ title: 'What came across from ' + name, body: h('div', { class: 'arrived' }, h('h3', null, 'In your project now'), h('ul', { class: 'got ok' }, got.map((t) => h('li', null, t))), list('Left out', left, 'bad'), list('Brought in, but not quite the same', diff, 'warn'), list('Good to know', [...notes, ...warn], 'info'), !issues.length && !warn.length ? h('p', { class: 'muted' }, 'Nothing was left out.') : null),
      actions: [issues.length || warn.length ? { label: 'Save this list', onClick: () => { app.save(name.replace(/\.\w+$/, '') + '-import.txt', text()); return false; } } : null, { label: 'Look at the model', kind: 'primary', onClick: () => { A.stage.fit(); } }].filter(Boolean) });
    return dl;
  };

  /* =====================================================================================
     A first part in six steps, on the real screen
     ===================================================================================== */
  const G = (sw.guide = { on: false }); let step = 0, card, ink, off = [], aside = null, seenR = null, timer = 0, raf = 0;
  const PART = 'first', an = () => app.doc.analyses[0], held1 = () => an().loads.find((l) => S.load[l.kind].group === 'Supports' && app.scopeItems(l.scope).length), push1 = () => an().loads.find((l) => ['force', 'pressure', 'moment', 'remoteForce'].includes(l.kind) && app.scopeItems(l.scope).length);
  const isHeld = (id) => { const l = held1(); return !!l && app.scopeItems(l.scope).some((i) => i.kind === 'face' && i.id === id); }, topFace = () => (isHeld(5) ? 1 : 5), named2 = (id, label) => label + (sw.known(id) ? ' (' + sw.known(id) + ')' : '');
  const amount = (l) => (l.kind === 'pressure' ? l.p : l.by === 'comp' ? Math.hypot(...['x', 'y', 'z'].map((k) => +l[k] || 0)) : l.mag), sizeKey = () => { const l = push1(); return l && l.kind === 'pressure' ? 'p' : l && l.by === 'comp' ? 'z' : 'mag'; };
  const add = (kind, face, more) => { const o = S.newLoad(kind, { name: A.uniq(S.load[kind].label, an().loads), scope: { kind: 'face', items: [[PART, face]] }, ...more }); app.edit('Add ' + S.load[kind].label.toLowerCase(), (d) => { d.analyses[0].loads.push(o); }); A.stage.setPicked([]); A.select(o.id); };
  const STEPS = [
    { title: 'Turn it round', text: () => 'Drag with ' + sw.mouseText('rotate') + ' until you see the far end of the bar, the one marked here.', at: () => ({ face: 0 }), ok: () => { const c = A.stage.viewer.getCamera && A.stage.viewer.getCamera(); return c && c.R && seenR && -c.R[6] > 0.25; }, act: () => A.stage.viewer.lookFrom([-1, -0.8, 0.7]) },
    { title: 'Hold that end', text: () => 'Click the end face. Then right-click it and choose ' + named2('load.fixed', 'Fixed support') + '.', at: () => ({ face: 0 }), ok: () => !!held1(), act: () => add('fixed', 0) },
    { title: 'Push on it', text: () => 'Click the ' + (topFace() === 5 ? 'top' : 'other end') + ', right-click it, and choose ' + named2('load.force', 'Force') + '.', at: () => ({ face: topFace() }), ok: () => !!push1(), act: () => add('force', topFace()) },
    { title: 'Say how hard', text: () => 'In Settings, type 500 N and press Enter. Any unit works.', at: () => ({ el: '.p-details [data-k=' + sizeKey() + ']' }), enter: () => { const l = push1(); A.stage.setPicked([]); if (l && !A.sel.includes(l.id)) A.select(l.id); if (innerWidth < 640) A.drawer('details'); }, ok: () => { const l = push1(); return !!l && !!amount(l); }, act: () => { const l = push1(); A.set(l.id, l.kind === 'pressure' ? 'p' : sizeKey(), l.kind === 'pressure' ? 1e5 : 500); } },
    { title: 'Solve', text: () => 'Press ' + sw.keyText('solve') + ', or the Solve button. The mesh is made on the way.', at: () => ({ el: '.stagebar .btn.primary' }), enter: () => { if (innerWidth < 640) A.drawer(''); }, ok: () => app.status(an().id) === 'solved' && A.stage.shown() && A.stage.shown().f, act: () => A.solve(an().id) },
    { title: 'Read the answer', text: () => { const s = A.stage.shown(), f = s && s.f; return (f ? 'The largest ' + (s.res.kind === 'vonMises' ? 'stress' : 'value') + ' is ' + app.fmt(f.max, f.q || A.quantity(s.res)) + '. ' : '') + sw.keyText('play') + ' makes it move. Pick another result in the outline to see more.'; }, at: () => ({ max: 1 }), ok: () => false, last: 1 }
  ];
  G.steps = STEPS; G.at = () => step;
  G.start = async function () {
    if (G.on) return; const keep = app.doc.parts.length && (app.canUndo() || !app.exampleId); if (A.closeHelp) A.closeHelp();
    aside = keep ? { doc: app.doc, assets: app.assets } : null; if (aside) { app.pref('aside', app.doc.name); await app.kv.set('aside', aside); }
    const d = S.newDoc('First part'), def = S.shape.box, a = S.newAnalysis('static', { name: 'Push down' }); d.units = sw.cfg.units || app.doc.units;
    d.parts = [S.newPart('solid', { type: 'shape', shape: 'box', p: Object.assign(S.defaults(def), { x: 0.12, y: 0.024, z: 0.016 }) }, { id: PART, name: 'Bar', mat: d.materials[0].id })]; d.mesh.size = 0.006; a.results = [S.newResult('vonMises'), S.newResult('deform')]; d.analyses = [a];
    if (app.ws !== 'analyze') app.go('analyze'); app.load(d); app.exampleId = null; A.select(a.id); G.on = true; step = 0; seenR = null;
    ink = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); ink.setAttribute('class', 'guide-ink'); ink.setAttribute('aria-hidden', 'true'); card = h('section', { class: 'guide', role: 'region', 'aria-label': 'First part, step by step', 'aria-live': 'polite' }); document.body.append(ink, card);
    off = ['doc', 'results', 'shown', 'job', 'select', 'picked', 'switch'].map((e) => app.on(e, () => { point(); check(); })); off.push(app.on('load', () => stop()), A.stage.viewer.on('viewchange', () => { seenR = seenR || (app.geom() ? 1 : null); point(); check(); })); addEventListener('resize', point);
    draw(); try { await app.build(); } catch (e) { /* shown elsewhere */ } if (G.on) { A.stage.view('iso'); setTimeout(() => { seenR = 1; point(); }, 600); }
  };
  function stop() { if (!G.on) return; G.on = false; clearTimeout(timer); timer = 0; off.forEach((f) => typeof f === 'function' && f()); removeEventListener('resize', point); card.remove(); ink.remove(); }
  G.stop = stop;
  sw.giveBack = async function () { const k = aside || (await app.kv.get('aside')); aside = null; app.pref('aside', false); if (!k || !k.doc) return; app.load(k.doc, { assets: k.assets }); A.select(app.doc.analyses[0] ? app.doc.analyses[0].id : 'g:geometry'); app.build().then(() => A.stage.fit(), () => {}); };
  const next = () => { timer = 0; if (!G.on) return; step = Math.min(step + 1, STEPS.length - 1); draw(); setTimeout(check, 50); };
  function check() { if (G.on && !timer && STEPS[step].ok()) { card.classList.add('done'); timer = setTimeout(next, step === 0 ? 700 : 450); } }
  function draw() {
    const s = STEPS[step]; card.classList.remove('done'); if (s.enter) s.enter(); const leave = () => { stop(); if (aside) sw.giveBack(); };
    card.replaceChildren(h('div', { class: 'guide-count', role: 'img', 'aria-label': 'Step ' + (step + 1) + ' of ' + STEPS.length }, STEPS.map((_, i) => h('i', { class: i < step ? 'past' : i === step ? 'now' : '' }))), h('h3', null, s.title), h('p', null, s.text()),
      h('div', { class: 'hello-foot' }, s.last ? [ui.button({ label: 'Keep this part', kind: aside ? undefined : 'primary', onClick: () => { stop(); aside = null; app.pref('aside', false); } }), aside ? ui.button({ label: 'Back to ' + (aside.doc.name.length > 16 ? 'my project' : aside.doc.name), kind: 'primary', onClick: leave }) : null] : [ui.button({ label: 'Do it for me', onClick: () => s.act() }), h('span', { class: 'grow' }), ui.button({ label: 'Stop here', kind: 'quiet', onClick: leave })]));
    point(); if (s.last) setTimeout(() => G.on && step === STEPS.length - 1 && (card.querySelector('p').textContent = s.text(), point()), 600);
  }
  /* a line from the card to the place it talks about */
  function point() {
    if (!G.on || raf) return; raf = requestAnimationFrame(() => {
      raf = 0; if (!G.on) return; const t = STEPS[step].at(), view = document.querySelector('.p-stage .view').getBoundingClientRect(); let x = null, y, r = 13, box = null;
      card.style.right = Math.max(8, innerWidth - view.right + 12) + 'px'; card.style.bottom = Math.max(8, innerHeight - view.bottom + 12) + 'px'; card.style.maxWidth = Math.max(220, Math.min(300, view.width - 24)) + 'px';
      if (t.el) { const e = document.querySelector(t.el); if (e) { box = e.getBoundingClientRect(); if (box.width) { x = Math.max(box.left, Math.min(box.right, card.getBoundingClientRect().left)); y = box.top + box.height / 2; } } }
      else { let p = null; const sh = A.stage.shown(), v = A.stage.viewer; if (t.max && sh && sh.f && sh.f.maxAt) p = [sh.f.maxAt.x, sh.f.maxAt.y, sh.f.maxAt.z]; else if (t.face != null && app.geom()) p = A.stage.spot({ part: PART, kind: 'face', id: t.face }); if (p && v.project) { const q = v.project(p); if (q) { x = view.left + q.x; y = view.top + q.y; } } }
      if (x == null || !isFinite(x)) { ink.innerHTML = ''; return; }
      const c = card.getBoundingClientRect(), cx = Math.max(c.left + 10, Math.min(c.right - 10, x)), cy = Math.max(c.top, Math.min(c.bottom, y)), L = Math.hypot(cx - x, cy - y) || 1, k = box ? 0 : r / L;
      ink.innerHTML = (box ? '<rect x="' + (box.left - 3) + '" y="' + (box.top - 3) + '" width="' + (box.width + 6) + '" height="' + (box.height + 6) + '" rx="4"/>' : '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>') + '<path d="M' + cx + ' ' + cy + 'L' + (x + (cx - x) * k) + ' ' + (y + (cy - y) * k) + '"/>';
    });
  }

  /* after start-up: ask once, or give back a project that was set aside when the page closed in the middle of the first part */
  app.on('ready', () => { sw.layout(); if (app.pref('aside')) app.say('“' + app.pref('aside') + '” was set aside for the first part.', 'info', { action: 'Bring it back', onAction: sw.giveBack, time: 15000 }); else if (!app.pref('welcomed')) sw.welcome(); });
})();
