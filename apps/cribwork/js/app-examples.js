/* Ready projects, one or more for each kind of analysis. TR.examples = [{id, name, kind, text, make() -> doc}]. The first is what a new visitor sees.
   Face numbers follow the list at the top of geom.js. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema;
  const mm = (x) => x / 1000, MPa = 1e6;
  const lib = (id) => JSON.parse(JSON.stringify(S.library.find((m) => m.id === id)));
  const shape = (id, name, shp, p, over) => { const def = S.shape[shp], o = S.newPart(def.kind, { type: 'shape', shape: shp, p: Object.assign(S.defaults(def), p) }, Object.assign({ id, name, mat: 'steel' }, over)); if (over && over.at) { o.place.t = over.at; delete o.at; } if (over && over.turn) { o.place.r = over.turn; delete o.turn; } return o; };
  const on = (kind, ...items) => ({ kind, items }), faces = (part, ...ids) => ({ kind: 'face', items: ids.map((i) => [part, i]) }), edges = (part, ...ids) => ({ kind: 'edge', items: ids.map((i) => [part, i]) });
  const load = (kind, name, o) => S.newLoad(kind, Object.assign({ name }, o)), res = (kind, o) => S.newResult(kind, o);
  /* a project: parts, materials beside steel, mesh settings, connections, analyses [type, name, settings, loads, results, over] */
  function project(name, { parts, mats, mesh, locals, conns, named, coords, units }, analyses) {
    const d = S.newDoc(name); d.units = units || 'mm'; d.parts = parts; const used = new Set(parts.map((p) => p.mat)); d.materials = ['steel', ...(mats || [])].filter((m) => used.has(m)).map(lib); Object.assign(d.mesh, mesh); d.mesh.locals = locals || []; d.connections = conns || []; d.named = named || []; d.coords = coords || [];
    for (const [type, title, set, loads, results, over] of analyses) { const a = S.newAnalysis(type, Object.assign({ name: title || S.analysis[type].label }, over)); Object.assign(a.set, set); a.loads = loads; a.results = results; d.analyses.push(a); }
    return d;
  }
  const contact = (name, a, b, o) => S.newConnection('contact', Object.assign({ name, a, b }, o));

  TR.examples = [
    { id: 'bracket', name: 'Shelf bracket', kind: 'static', text: 'Steel bracket bolted to a wall with 1.2 kN on the shelf leg. Stress in the inside fillet, safety factor, reactions.', make() {
      const b = shape('brk', 'Bracket', 'bracket', { a: mm(80), b: mm(70), w: mm(50), t: mm(8), rf: mm(8), rh: mm(5.5), nh: 2 }), hold = load('fixed', 'Wall bolts', { scope: faces('brk', 10, 12) });
      return project('Shelf bracket', { parts: [b], mesh: { size: mm(5) }, locals: [S.newMeshLocal('size', { name: 'Fillet', scope: faces('brk', 8), size: mm(2) })], named: [{ id: 'n-wall', name: 'Wall holes', scope: faces('brk', 10, 12), rule: null }, { id: 'n-shelf', name: 'Shelf holes', scope: faces('brk', 9, 11), rule: null }] },
        [['static', 'Weight on the shelf', {}, [hold, load('force', 'Shelf load', { scope: { kind: 'named', id: 'n-shelf' }, by: 'vector', mag: 1200, dir: [0, 0, -1] }), load('gravity', 'Self weight', {})], [res('vonMises'), res('deform'), res('safety'), res('principal'), res('reaction', { name: 'Force at the wall', load: hold.id }), res('path', { name: 'Through the fillet', a: [mm(8), mm(25), mm(8)], b: [0, mm(25), 0], field: 's.vm' })]],
          ['modal', 'Vibration', { nModes: 6 }, [load('fixed', 'Wall bolts', { scope: faces('brk', 10, 12) })], [res('deform', { set: 0 })]]]); } },

    { id: 'plate', name: 'Plate with a hole', kind: 'static', text: 'The textbook stress concentration: a plate pulled at both ends. The path plot runs from the hole to the edge.', make() {
      return project('Plate with a hole', { parts: [shape('pl', 'Plate', 'plateHole', { x: mm(200), y: mm(100), z: mm(10), r: mm(10) }, { mat: 'al6061' })], mats: ['al6061'], mesh: { size: mm(8) }, locals: [S.newMeshLocal('size', { name: 'Around the hole', scope: faces('pl', 6), size: mm(2) })] },
        [['static', 'Pull', {}, [load('frictionless', 'Held end', { scope: faces('pl', 0) }), load('disp', 'Stop sliding', { scope: on('vertex', ['pl', 0]), uy: 0, uz: 0 }), load('disp', 'Stop turning', { scope: on('vertex', ['pl', 3]), uz: 0 }), load('pressure', 'Pull', { scope: faces('pl', 1), p: -50 * MPa })], [res('normalStress', { name: 'Stress along X', comp: 'x' }), res('vonMises'), res('path', { name: 'Hole to edge', a: [mm(100), mm(60.01), mm(5)], b: [mm(100), mm(100), mm(5)], field: 's.xx' }), res('deform')]]]); } },

    { id: 'bolt', name: 'Preloaded bolt', kind: 'contact', text: 'Two plates clamped by an M10 bolt at 20 kN, then pulled apart. Frictional contact, bolt preload, two load steps.', make() {
      const P = { x: mm(50), y: mm(50), z: mm(12), r: mm(5.5) }, c = mm(25);
      return project('Preloaded bolt', { parts: [shape('low', 'Lower plate', 'plateHole', P), shape('top', 'Upper plate', 'plateHole', P, { at: [0, 0, mm(12)] }), shape('blt', 'Bolt', 'bolt', { d: mm(10), l: mm(34), af: mm(16), hh: mm(6.4), nut: true }, { mat: 'steel4140', at: [c, c, mm(-10)] })], mats: ['steel4140'], mesh: { size: mm(7) },
        conns: [contact('Upper plate on lower plate', faces('top', 4), faces('low', 5), { type: 'frictional', mu: 0.2 }), contact('Head on upper plate', faces('blt', 2), faces('top', 5), { type: 'bonded' }), contact('Nut on lower plate', faces('blt', 12), faces('low', 4), { type: 'bonded' })] },
        [['static', 'Clamp, then pull', { steps: 2, sub0: 1 }, [load('fixed', 'Base', { scope: faces('low', 0, 1) }), load('bolt', 'Preload', { scope: faces('blt', 1), F: 20000 }), load('force', 'Pull', { scope: faces('top', 0, 1), mag: { tab: [[0, 0], [1, 0], [2, 6000]] }, dir: [0, 0, 1] })], [res('vonMises'), res('contactTool', { name: 'Clamping pressure', show: 'pressure' }), res('contactTool', { name: 'Contact status', show: 'status' }), res('deform')]]]); } },

    { id: 'vessel', name: 'Pressure vessel', kind: 'static', text: 'Domed vessel at 6 MPa. Membrane, bending and peak stress are split out along a line through the wall.', make() {
      return project('Pressure vessel', { parts: [shape('ves', 'Vessel', 'vessel', { r: mm(150), t: mm(12), h: mm(300) }, { mat: 'ss304' })], mats: ['ss304'], mesh: { size: mm(26) }, coords: [{ id: 'ax', name: 'Vessel axes', type: 'cyl', o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] }] },
        [['static', 'Working pressure', {}, [load('disp', 'Free to grow, not to drift', { scope: edges('ves', 0), cs: 'ax', uy: 0, uz: 0 }), load('pressure', 'Inside pressure', { scope: faces('ves', 0, 2, 3), p: 6 * MPa })], [res('vonMises'), res('deform'), res('safety'), res('path', { name: 'Through the wall', a: [mm(150), 0, mm(150)], b: [mm(162), 0, mm(150)], linear: true })]]]); } },

    { id: 'fork', name: 'Tuning fork', kind: 'modal', text: 'A steel fork cut to sound near 440 Hz. Natural frequencies and mode shapes, with the sounding mode animated.', make() {
      const t = 4, g = 8, L = 86, w = 2 * t + g, y = (v) => mm(v - w / 2), pts = [[0, y(0)], [mm(L), y(0)], [mm(L), y(t)], [0, y(t)], [0, y(t + g)], [mm(L), y(t + g)], [mm(L), y(w)], [0, y(w)], [mm(-7), y(w - 3)], [mm(-10), mm(2)], [mm(-45), mm(2)], [mm(-45), mm(-2)], [mm(-10), mm(-2)], [mm(-7), y(3)]];
      return project('Tuning fork', { parts: [shape('frk', 'Fork', 'extrude', { pts, h: mm(4) })], mesh: { size: mm(3) } }, [['modal', 'Natural frequencies', { nModes: 8 }, [load('fixed', 'Handle end', { scope: faces('frk', 12) })], [res('deform', { set: 3, name: 'Mode shape' }), res('vonMises', { set: 3, name: 'Relative stress' })]]]); } },

    { id: 'arm', name: 'Vibrating arm', kind: 'harmonic', text: 'Aluminum arm shaken by 10 N at its tip from 10 to 1500 Hz. Read the resonance peaks from the response curve.', make() {
      const tip = faces('arm', 1);
      return project('Vibrating arm', { parts: [shape('arm', 'Arm', 'box', { x: mm(200), y: mm(25), z: mm(8) }, { mat: 'al6061' })], mats: ['al6061'], mesh: { size: mm(8), method: 'hex' } }, [['harmonic', 'Sine sweep', { f0: 10, f1: 1500, nf: 80, spacing: 'cluster', nModes: 8, zeta: 0.02 }, [load('fixed', 'Clamp', { scope: faces('arm', 0) }), load('force', 'Shaker', { scope: tip, mag: 10, dir: [0, 0, 1] })], [res('freqResp', { name: 'Tip response', scope: tip, comp: 'z' }), res('vonMises', { set: 'max' }), res('deform', { set: 'max' })]]]); } },

    { id: 'hit', name: 'Knock on a beam', kind: 'transient', text: 'A half-millisecond knock on a cantilever, followed for 20 ms. The tip rings at its first natural frequency.', make() {
      const tip = faces('bm', 1);
      return project('Knock on a beam', { parts: [shape('bm', 'Beam', 'box', { x: mm(150), y: mm(15), z: mm(6) })], mesh: { size: mm(7), method: 'hex' } }, [['transient', 'Knock', { tEnd: 0.02, dt: 2e-4, outEvery: 1, beta: 1e-5 }, [load('fixed', 'Clamp', { scope: faces('bm', 0) }), load('force', 'Knock', { scope: tip, mag: { tab: [[0, 0], [2.5e-4, 200], [5e-4, 0], [1, 0]] }, dir: [0, 0, -1] })], [res('history', { name: 'Tip movement', scope: tip, field: 'u.z', stat: 'avg' }), res('deform'), res('vonMises', { set: 'max', name: 'Highest stress over time' })]]]); } },

    { id: 'column', name: 'Slender column', kind: 'buckling', text: 'A square aluminum post under 1 kN. The multiplier is how many times the load it takes to buckle; Euler gives nearly the same.', make() {
      const st = S.newAnalysis('static', { id: 'col-st', name: 'Dead load' }), base = () => load('fixed', 'Base', { scope: faces('col', 4) });
      const d = project('Slender column', { parts: [shape('col', 'Post', 'box', { x: mm(12), y: mm(12), z: mm(400) }, { mat: 'al6061' })], mats: ['al6061'], mesh: { size: mm(10), method: 'hex' } }, []);
      st.loads = [base(), load('force', 'Dead load', { scope: faces('col', 5), mag: 1000, dir: [0, 0, -1] })]; st.results = [res('normalStress', { comp: 'z', name: 'Stress along the post' })]; const bk = S.newAnalysis('buckling', { name: 'Buckling', from: 'col-st' }); bk.results = [res('deform', { set: 0, name: 'Buckled shape' })]; d.analyses = [st, bk]; return d; } },

    { id: 'sink', name: 'Heat sink', kind: 'thermal', text: '20 W into the base of an aluminum heat sink with air over the fins, then the stress that the uneven heat causes.', make() {
      const n = 8, air = [0, 1, 3, 4, ...Array.from({ length: 28 }, (_, i) => 5 + i)], th = S.newAnalysis('thermal', { id: 'sink-th', name: 'Steady heat' });
      const d = project('Heat sink', { parts: [shape('snk', 'Heat sink', 'fin', { x: mm(60), y: mm(50), b: mm(5), h: mm(22), t: mm(2), n }, { mat: 'al6061' })], mats: ['al6061'], mesh: { size: mm(5) } }, []);
      th.loads = [load('heatFlow', 'Chip heat', { scope: faces('snk', 2), Q: 20 }), load('convection', 'Air', { scope: faces('snk', ...air), h: 25, T: 298.15 })]; th.results = [res('temperature'), res('heatFluxR')];
      const st = S.newAnalysis('static', { name: 'Thermal stress', from: 'sink-th' }); st.loads = [load('frictionless', 'Seat and two stops', { scope: faces('snk', 0, 2, 3) })]; st.results = [res('deform'), res('vonMises')]; d.analyses = [th, st]; return d; } },

    { id: 'quench', name: 'Quenched ring', kind: 'thermalT', text: 'A steel ring at 850 °C dropped into oil. Watch the skin cool ahead of the middle over two minutes.', make() {
      return project('Quenched ring', { parts: [shape('rng', 'Ring', 'tube', { ro: mm(50), ri: mm(28), h: mm(40) }, { mat: 'steel4140' })], mats: ['steel4140'], mesh: { size: mm(8) } }, [['thermalT', 'Oil quench', { t0: 1123.15, tEnd: 120, dt: 0.5, dtMax: 6 }, [load('convection', 'Oil', { scope: faces('rng', 0, 1, 2, 3), h: 800, T: 333.15 })], [res('history', { name: 'Outside', scope: faces('rng', 2), field: 'T', stat: 'avg' }), res('temperature'), res('history', { name: 'Hottest point', scope: { kind: 'body', items: [['rng', 0]] }, field: 'T', stat: 'max' })]]]); } },

    { id: 'board', name: 'Circuit board on a shaker', kind: 'random', text: 'A 1.6 mm board modeled as a shell, held on three edges and shaken with a qualification spectrum.', make() {
      const m = Object.assign(lib('abs'), { id: 'fr4', name: 'FR-4 board', rho: 1900, E: 2.2e10, nu: 0.16, Sy: 0, Su: 3e8, color: '#5f8a6a' });
      const d = project('Circuit board on a shaker', { parts: [shape('brd', 'Board', 'sheet', { x: mm(160), y: mm(100), r: 0 }, { mat: 'steel', thick: mm(1.6) })], mesh: { size: mm(6) } }, [['random', 'Qualification test', { nModes: 20, zeta: 0.03 }, [load('simpleSup', 'Rails', { scope: edges('brd', 1, 3) }), load('fixed', 'Edge connector', { scope: edges('brd', 0) }), load('psdIn', 'Shaker', {})], [res('vonMises'), res('deform')]]]); d.materials.push(m); d.parts[0].mat = 'fr4'; return d; } },

    { id: 'frame', name: 'Portal frame in an earthquake', kind: 'spectrum', text: 'A 6 m steel portal modeled with beams and shaken sideways by a design spectrum.', make() {
      return project('Portal frame in an earthquake', { units: 'm', parts: [shape('frm', 'Portal', 'frame', { nodes: [[0, 0, 0], [0, 0, 4], [3, 0, 5], [6, 0, 4], [6, 0, 0], [0, 5, 0], [0, 5, 4], [3, 5, 5], [6, 5, 4], [6, 5, 0]], members: [[1, 2], [2, 3], [3, 4], [4, 5], [6, 7], [7, 8], [8, 9], [9, 10], [2, 7], [3, 8], [4, 9]] }, { sec: 'I', dims: [[0.18], [0.18], [0.0085], [0.014]], up: [0, 1, 0] })], mesh: { size: 0.25 } }, [['spectrum', 'Design earthquake', { nModes: 12, combine: 'cqc', zeta: 0.05 }, [load('fixed', 'Feet', { scope: on('vertex', ['frm', 0], ['frm', 4], ['frm', 5], ['frm', 9]) }), load('spectrumIn', 'Ground motion', { dir: [1, 0, 0], tab: [[0.3, 0.9], [1, 2.9], [2, 5.9], [8, 5.9], [20, 3], [50, 2.4]] })], [res('deform'), res('vonMises')]]]); } },

    { id: 'rubber', name: 'Rubber mount', kind: 'static', text: 'A rubber puck squeezed by a third of its height. Large deflection, neo-Hookean rubber, force against travel.', make() {
      const top = load('disp', 'Squeeze', { scope: faces('puk', 1), ux: 0, uy: 0, uz: -mm(6) });
      return project('Rubber mount', { parts: [shape('puk', 'Puck', 'cyl', { r: mm(15), h: mm(20) }, { mat: 'rubber' })], mats: ['rubber'], mesh: { size: mm(4), method: 'hex' } }, [['static', 'Squeeze', { large: true, sub0: 6, subMin: 6, subMax: 60 }, [load('fixed', 'Base plate', { scope: faces('puk', 0) }), top], [res('deform'), res('vonMises'), res('reaction', { name: 'Squeeze force', load: top.id })]]]); } },

    { id: 'rotor', name: 'Spinning disk', kind: 'static', text: 'A rotor at 12,000 rpm. Hoop stress peaks at the bore; try a parameter study on the bore radius.', make() {
      const c = { id: 'cyl', name: 'Rotor axes', type: 'cyl', o: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] };
      return project('Spinning disk', { parts: [shape('dsk', 'Disk', 'disk', { ro: mm(150), ri: mm(25), t: mm(20) }, { mat: 'ti64' })], mats: ['ti64'], mesh: { size: mm(12) }, coords: [c] }, [['static', 'Full speed', {}, [load('cylSup', 'Shaft', { scope: faces('dsk', 3), radial: 'free', axial: 'fixed', tangential: 'fixed' }), load('rotvel', 'Spin', { w: (12000 * Math.PI) / 30 })], [res('normalStress', { name: 'Hoop stress', comp: 'y', cs: 'cyl' }), res('vonMises'), res('deform')]]]); } },

    { id: 'topo', name: 'Lighter wall bracket', kind: 'topo', text: 'Start from a solid block and keep a third of it. The rest is carved away where it carries no load.', make() {
      return project('Lighter wall bracket', { parts: [shape('blk', 'Design space', 'box', { x: mm(120), y: mm(16), z: mm(60) }, { mat: 'al6061' })], mats: ['al6061'], mesh: { size: mm(4), method: 'hex', order: 'linear' } }, [['topo', 'Lightest layout', { keep: 0.35, iters: 40 }, [load('fixed', 'Wall', { scope: faces('blk', 0) }), load('force', 'Tip load', { scope: edges('blk', 1), mag: 1000, dir: [0, 0, -1] })], [res('density'), res('deform')]]]); } },

    { id: 'drop', name: 'Ball on a plate', kind: 'explicit', text: 'A steel ball hits a thin aluminum plate at 20 m/s. Half a millisecond in tiny steps, with yielding.', make() {
      const al = Object.assign(lib('al6061'), { plastic: 'bilinear' });
      const d = project('Ball on a plate', { parts: [shape('plt', 'Plate', 'box', { x: mm(100), y: mm(100), z: mm(3) }, { mat: 'al6061' }), shape('bal', 'Ball', 'sphere', { r: mm(10), ri: 0 }, { at: [mm(50), mm(50), mm(13.05)] })], mats: ['al6061'], mesh: { size: mm(4), order: 'linear' }, conns: [contact('Ball on plate', faces('bal', 0), faces('plt', 5), { type: 'frictional', mu: 0.2 })] }, [['explicit', 'Impact', { tEnd: 4e-4, nOut: 40 }, [load('fixed', 'Plate rim', { scope: faces('plt', 0, 1, 2, 3) })], [res('deform'), res('vonMises'), res('plasticStrain')]]]); d.materials = d.materials.map((m) => (m.id === 'al6061' ? al : m)); if (S.load.initVel) d.analyses[0].loads.push(load('initVel', 'Ball speed', { scope: { kind: 'body', items: [['bal', 0]] }, by: 'vector', mag: 20, dir: [0, 0, -1] })); return d; } }
  ];
})();
