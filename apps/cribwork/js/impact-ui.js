/* Cribwork Impact workspace: pick what happens, set it up in a few fields, run it and watch.
   It keeps its own small project, so nothing here touches the one open in Analyze until you ask for it.
   The scrubber under the picture is the force history itself: drag along it to move through the impact. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, V = TR.v3, app = TR.app;
  if (!app || !app.workspace) return;
  const ui = app.ui, h = ui.h, rad = Math.PI / 180, ID = 'impact-run';
  const L = (k, label, o) => Object.assign({ k, label, t: 'num', q: 'length', min: 1e-6 }, o), A = (k, label, o) => Object.assign({ k, label, t: 'num', q: 'angle' }, o), metric = () => app.units === 'mm' || app.units === 'm';
  /* impact speeds read better in m/s than in the mm/s of a millimetre project */
  const SP = (k, label) => ({ k, get label() { return metric() ? label + ' (m/s)' : label; }, t: 'num', get q() { return metric() ? 'none' : 'velocity'; }, min: 0 }), speedText = (v) => (metric() ? +v.toPrecision(3) + ' m/s' : app.fmt(v, 'velocity', { digits: 3 }));

  /* ================= things that can be thrown ================= */
  const SHAPES = {
    block: { label: 'Block', shape: 'box', d: { x: 0.06, y: 0.04, z: 0.03 }, f: [L('x', 'Length'), L('y', 'Width'), L('z', 'Height')], p: (o) => ({ x: o.x, y: o.y, z: o.z }) },
    ball: { label: 'Ball', shape: 'sphere', d: { r: 0.02 }, f: [L('r', 'Radius')], p: (o) => ({ r: o.r, ri: 0 }) },
    rod: { label: 'Rod', shape: 'cyl', d: { r: 0.006, h: 0.04 }, f: [L('r', 'Radius'), L('h', 'Length')], p: (o) => ({ r: o.r, h: o.h }) },
    tube: { label: 'Tube', shape: 'tube', d: { r: 0.02, w: 0.002, h: 0.09 }, f: [L('r', 'Outer radius'), L('w', 'Wall'), L('h', 'Length')], p: (o) => ({ ro: o.r, ri: Math.max(o.r - o.w, o.r * 0.05), h: o.h }) },
    can: { label: 'Thin can, open ends', shape: 'shellCyl', d: { r: 0.033, w: 0.0005, h: 0.12 }, f: [L('r', 'Radius'), L('w', 'Wall'), L('h', 'Length')], p: (o) => ({ r: o.r, h: o.h, deg: 2 * Math.PI }), thick: (o) => o.w },
    bracket: { label: 'L-bracket', shape: 'bracket', d: { a: 0.06, b: 0.06, w: 0.04, t: 0.006 }, f: [L('a', 'Leg one'), L('b', 'Leg two'), L('w', 'Width'), L('t', 'Thickness')], p: (o) => ({ a: o.a, b: o.b, w: o.w, t: o.t, rf: o.t, rh: Math.min(o.w * 0.11, o.a * 0.075), nh: 2 }) }
  };
  let presets = [];
  const mats = () => [...presets.map((m) => [m.id, m.name]), ...app.doc.materials.filter((m) => !presets.some((q) => q.id === m.id)).map((m) => ['doc:' + m.id, m.name + ' (this project)']), ['rigid', 'Rigid, never deforms']];
  const mine = () => app.doc.parts.filter((p) => !p.suppressed && p.kind !== 'line').map((p) => ['doc:' + p.id, p.name + ' (this project)']);
  const objFields = (o, only) => { const s = SHAPES[o.shape]; return [{ k: 'shape', label: 'Shape', t: 'opt', opts: [...Object.entries(SHAPES).filter(([k]) => !only || only.includes(k)).map(([k, v]) => [k, v.label]), ...(only ? [] : mine())] }, ...(s ? s.f : []), { k: 'mat', label: 'Material', t: 'opt', opts: mats() }]; };
  const obj = (shape, mat) => Object.assign({ shape, mat }, SHAPES[shape].d);
  const own = (o) => { const p = /^doc:/.test(o.shape) && app.doc.parts.find((q) => q.id === o.shape.slice(4)); if (/^doc:/.test(o.shape) && !p) o.shape = 'block', Object.assign(o, SHAPES.block.d); return p; };
  function makePart(d, id, name, o, r) {
    const from = own(o), s = SHAPES[o.shape], shape = from ? null : s.shape;
    const p = from ? Object.assign(app.clone(from), { id, name: from.name }) : S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: Object.assign(S.defaults(S.shape[shape]), s.p(o)) }, { id, name });
    p.place = { t: [0, 0, 0], r: r || [0, 0, 0] };
    if (s && s.thick) p.thick = s.thick(o);
    p.mat = material(d, o.mat); p.stiffness = o.mat === 'rigid' ? 'rigid' : 'flex';
    d.parts.push(p);
    return p;
  }
  function material(d, key) {
    const src = /^doc:/.test(key) ? app.doc.materials.find((m) => m.id === key.slice(4)) : presets.find((m) => m.id === key) || Object.assign(app.clone(S.library[0]), { id: 'im-rigid', name: 'Rigid (steel)' });
    const m = Object.assign(S.defaults(S.material), app.clone(src || presets[0]));
    if (!d.materials.some((q) => q.id === m.id)) d.materials.push(m);
    return m.id;
  }

  /* ================= the five scenarios ================= */
  const at = (p) => p.place.t, mid = (b) => [0, 1, 2].map((i) => (b[i] + b[i + 3]) / 2), wall = (o) => S.newLoad('rigidWall', o), go = (id, v) => S.newLoad('initVel', { name: 'Starting speed', scope: { kind: 'body', items: [[id, 0]] }, by: 'comp', x: v[0], y: v[1], z: v[2] });
  const SC = {
    drop: {
      label: 'Drop', about: 'Falls from a height and lands on a hard floor.', icon: 'M5 1.500h6v5H5zM8 8v4M6 10.500L8 12.500l2-2M1.500 14.500h13',
      p: { o: obj('block', 'im-abs'), height: 1.5, tilt: 25 * rad, roll: 10 * rad, mu: 0.3 },
      fields: [L('height', 'Drop height'), A('tilt', 'Tilt'), A('roll', 'Roll'), { k: 'mu', label: 'Floor friction', t: 'num', min: 0 }],
      r: (p) => [p.roll, p.tilt, 0], speed: (p) => Math.sqrt(2 * TR.g0 * p.height), objs: (p) => [['o', 'What falls', p.o]],
      place(d, p, B, v) { const q = d.parts[0], b = B[0], c = mid(b); at(q)[0] -= c[0]; at(q)[1] -= c[1]; at(q)[2] -= b[2] - 1e-5; return [wall({ name: 'Floor', p: [0, 0, 0], dir: [0, 0, 1], mu: p.mu }), go('a', [0, 0, -v]), S.newLoad('gravity')]; }
    },
    wall: {
      label: 'Hit a wall', about: 'Flies into a wall that doesn’t give.', icon: 'M13 1.500v13M13 4l2-2M13 8l2-2M13 12l2-2M1 5.500h5v5H1zM7.500 8H11',
      p: { o: obj('tube', 'im-al6061'), v: 40, yaw: 0, mu: 0.2 },
      fields: [SP('v', 'Speed'), A('yaw', 'Angle off square'), { k: 'mu', label: 'Wall friction', t: 'num', min: 0 }],
      r: (p) => [0, 90 * rad, p.yaw], speed: (p) => p.v, objs: (p) => [['o', 'What hits it', p.o]],
      place(d, p, B, v) { const q = d.parts[0], b = B[0], c = mid(b); at(q)[0] -= b[3] + 1e-5; at(q)[1] -= c[1]; at(q)[2] -= c[2]; return [wall({ name: 'Wall', p: [0, 0, 0], dir: [-1, 0, 0], mu: p.mu }), go('a', [v, 0, 0])]; }
    },
    shoot: {
      label: 'Strike a plate', about: 'A projectile meets a plate held around its edges.', icon: 'M9 1.500h3v13H9zM1 8h5M4 6l2 2-2 2',
      p: { o: Object.assign(obj('ball', 'im-4340'), { r: 0.005 }), v: 600, angle: 0, x: 0.06, y: 0.06, t: 0.004, pm: 'im-al6061', mu: 0.1 },
      fields: [SP('v', 'Speed'), A('angle', 'Angle off square'), { k: 'mu', label: 'Friction', t: 'num', min: 0 }], more: { title: 'Plate', fields: () => [L('x', 'Length'), L('y', 'Width'), L('t', 'Thickness'), { k: 'pm', label: 'Material', t: 'opt', opts: mats().filter((m) => m[0] !== 'rigid') }] },
      only: ['ball', 'rod', 'block'], r: (p) => [0, -p.angle, 0], speed: (p) => p.v, objs: (p) => [['o', 'Projectile', p.o]],
      extra(d, p) { const q = S.newPart('solid', { type: 'shape', shape: 'box', p: { x: p.x, y: p.y, z: p.t } }, { id: 'b', name: 'Plate', mat: material(d, p.pm) }); at(q)[0] = -p.x / 2; at(q)[1] = -p.y / 2; d.parts.push(q); },
      place(d, p, B, v, G) {
        const q = d.parts[0], b = B[0], c = mid(b), dir = [Math.sin(p.angle), 0, -Math.cos(p.angle)], up = p.t + (c[2] - b[2]) + 1e-5; at(q)[0] += -c[0] - (Math.tan(p.angle) * (c[2] - b[2])); at(q)[1] -= c[1]; at(q)[2] += up - c[2];
        const rim = G.parts.find((g) => g.id === 'b').faces.filter((f) => f.n && Math.abs(f.n[2]) < 0.5).map((f) => ['b', f.id]);
        return [S.newLoad('fixed', { name: 'Held edges', scope: { kind: 'face', items: rim } }), go('a', V.mul(dir, v))];
      }
    },
    crush: {
      label: 'Crush', about: 'Squeezed between a fixed plate and one driven down.', icon: 'M2 2h12M2 14h12M5 4.500c0 2 2 2 2 3.500s-2 1.500-2 3.500M11 4.500c0 2-2 2-2 3.500s2 1.500 2 3.500',
      p: { o: obj('can', 'im-steel'), v: 15, part: 0.5, mu: 0.2 },
      fields: [SP('v', 'Plate speed'), { k: 'part', label: 'Crush it by', t: 'num', q: 'percent', min: 0.01, max: 0.95 }, { k: 'mu', label: 'Friction', t: 'num', min: 0 }],
      r: () => [0, 0, 0], speed: (p) => p.v, still: true, objs: (p) => [['o', 'What gets crushed', p.o]], time: (p, B) => ((B[0][5] - B[0][2]) * p.part) / p.v,
      place(d, p, B, v) { const q = d.parts[0], b = B[0], c = mid(b), H = b[5] - b[2]; at(q)[0] -= c[0]; at(q)[1] -= c[1]; at(q)[2] -= b[2] - 1e-6; return [wall({ name: 'Bottom plate', p: [0, 0, 0], dir: [0, 0, 1], mu: p.mu }), wall({ name: 'Driven plate', p: [0, 0, H + 2e-6], dir: [0, 0, -1], mu: p.mu, motion: 'speed', v })]; }
    },
    collide: {
      label: 'Collide', about: 'Two bodies meet, head on or offset.', icon: 'M1 5h4.500v6H1zM10.500 5H15v6h-4.500zM7 6l2 4M9 6l-2 4',
      p: { o: obj('block', 'im-al6061'), q: obj('ball', 'im-steel'), v: 20, w: 20, off: 0, mu: 0.2 },
      fields: [SP('v', 'Speed of the first'), SP('w', 'Speed of the second'), L('off', 'Sideways offset', { min: null }), { k: 'mu', label: 'Friction', t: 'num', min: 0 }],
      r: () => [0, 0, 0], speed: (p) => p.v + p.w, objs: (p) => [['o', 'First body', p.o], ['q', 'Second body', p.q]],
      place(d, p, B) { const [a, b] = d.parts, ca = mid(B[0]), cb = mid(B[1]); at(a)[0] -= B[0][3] + 1e-5; at(a)[1] -= ca[1]; at(a)[2] -= ca[2]; at(b)[0] -= B[1][0] - 1e-5; at(b)[1] -= cb[1] - p.off; at(b)[2] -= cb[2]; return [go('a', [p.v, 0, 0]), go('b', [-p.w, 0, 0])]; }
    }
  };
  const FINE = { coarse: 1200, medium: 5000, fine: 20000 }, SHOW = { vm: ['Stress', 'stress', 'Equivalent stress'], ep: ['Plastic strain', 'strain', 'Equivalent plastic strain'], v: ['Speed', 'velocity', 'Speed'] };
  const st = { kind: 'drop', fine: 'medium', auto: true, tEnd: 0.002, show: 'vm', chart: 'force' }, P = () => SC[st.kind].p;

  /* the project behind the scenario. Needs two passes over the geometry: sizes first, then places. */
  async function compose() {
    const c = SC[st.kind], p = P(), d = S.newDoc(c.label); d.materials = []; d.units = app.units;
    c.objs(p).forEach(([, title, o], i) => makePart(d, i ? 'b' : 'a', o.shape in SHAPES ? SHAPES[o.shape].label.split(',')[0] : title, o, i ? [0, 0, 0] : c.r(p)));
    if (c.extra) c.extra(d, p);
    if (d.parts[1] && d.parts[1].name === d.parts[0].name) d.parts[1].name += ' 2';
    let G = await app.rpc('geom', { doc: d }); const B = d.parts.map((q) => G.parts.find((g) => g.id === q.id).bbox), v = c.speed(p);
    const loads = c.place(d, p, B, v, G), size = (q) => { const g = G.parts.find((k) => k.id === q.id), n = q.stiffness === 'rigid' ? 600 : FINE[st.fine]; const hexes = g.prim && ['box', 'cyl', 'tube'].includes(g.prim.shape); return g.kind === 'surface' ? Math.sqrt(g.area / (n * 0.6)) : Math.cbrt(g.vol / (hexes ? n : n / 4.5) / (q.id === 'b' && st.kind === 'shoot' ? 2.5 : 1)); };   // a brick's volume holds about five tets
    Object.assign(d.mesh, { order: 'linear', method: 'auto', size: 0 });
    d.mesh.locals = d.parts.map((q) => S.newMeshLocal('size', { name: q.name + ' size', scope: { kind: 'body', items: [[q.id, 0]] }, how: 'size', size: size(q) }));
    /* long enough to stop and come away: wave trips, elastic bounce and plastic stopping time, whichever is longest */
    const auto = c.time ? c.time(p, B) : Math.max(...d.parts.filter((q) => q.stiffness !== 'rigid').map((q) => {
      const m = d.materials.find((k) => k.id === q.mat), g = B[d.parts.indexOf(q)], len = Math.hypot(g[3] - g[0], g[4] - g[1], g[5] - g[2]), E = m.foam ? m.foam[0][1] * 10 : m.E, sy = m.jc && m.rate === 'jc' ? m.jc[0][0] : m.plastic !== 'none' ? m.Sy : m.foam ? m.foam[0][1] : 0;
      if (q.id === 'b' && st.kind === 'shoot') return (2.5 * p.t + 6 * (p.o.r || p.o.z)) / v;
      if (st.kind === 'shoot') return 0;
      const vol = G.parts.find((k) => k.id === q.id).vol || 1, r = Math.cbrt(vol) * 0.62, mass = m.rho * vol, hertz = 2.87 * (mass * mass / (r * (E / 2) ** 2 * Math.max(v, 0.1))) ** 0.2;
      return Math.max((12 * len) / Math.sqrt(E / m.rho), 3 * hertz, sy ? (3 * m.rho * v * len) / sy : 0);
    }), 1e-6);
    if (st.auto) st.tEnd = +auto.toPrecision(2);
    const a = S.newAnalysis('explicit', { id: ID, name: c.label, loads }); Object.assign(a.set, { tEnd: st.tEnd, mu: p.mu, nOut: 60 });
    a.results = [S.newResult('vonMises'), S.newResult('plasticStrain')]; d.analyses = [a];
    G = await app.rpc('geom', { doc: d });              // now with everything in its place
    return { d, G, v, walls: loads.filter((l) => l.kind === 'rigidWall') };
  }

  /* ================= the page ================= */
  const CSS = `
  .im { position: absolute; inset: 0; display: grid; grid-template-columns: 288px minmax(0, 1fr) 348px; background: var(--panel); color: var(--ink); }
  .im-set, .im-out { overflow-y: auto; min-height: 0; } .im-set { border-right: 1px solid var(--line2); } .im-out { border-left: 1px solid var(--line2); }
  .im-mid { display: flex; flex-direction: column; min-width: 0; min-height: 0; } .im-view { position: relative; flex: 1; min-height: 0; overflow: hidden; touch-action: none; }
  .im-view canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; } .im-hud { position: absolute; inset: 0; pointer-events: none; }
  .im-pick { display: grid; grid-template-columns: repeat(5, 1fr); border-bottom: 1px solid var(--line); } .im-pick button { border: 0; border-right: 1px solid var(--line); background: none; color: var(--ink2); font: 500 13px/1.15 var(--tight); padding: 9px 3px 8px; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 6px; }
  .im-pick button:last-child { border-right: 0; } .im-pick button:hover { background: var(--panel2); } .im-pick button[aria-pressed=true] { background: var(--tint); color: var(--accent); } .im-pick button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .im-pick svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 1.200; } .im-set h3, .im-out h3 { font-size: 14px; font-weight: 600; margin: 0; padding: 11px 12px 0; }
  .im-set section, .im-out section { border-bottom: 1px solid var(--line); } .im-about { margin: 0; padding: 10px 12px; color: var(--ink2); } .im-foot { position: sticky; bottom: 0; background: var(--panel); border-top: 1px solid var(--line2); padding: 10px 12px; display: grid; gap: 8px; }
  .im-foot .btn { width: 100%; height: 34px; } .im-time { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-top: 1px solid var(--line); } .im-time output { font: 500 14px var(--tight); min-width: 64px; text-align: right; font-variant-numeric: tabular-nums; }
  .im-track { flex: 1; height: 52px; position: relative; cursor: ew-resize; touch-action: none; border-radius: var(--r); background: var(--panel2); } .im-track:focus-visible { outline: 2px solid var(--accent); } .im-track svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .im-track .gone { fill: var(--accent); opacity: .22; } .im-track .rest { fill: var(--ink3); opacity: .16; } .im-track .edge { fill: none; stroke: var(--accent); stroke-width: 1.500; vector-effect: non-scaling-stroke; } .im-head { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--ink); pointer-events: none; }
  .im-tools { position: absolute; left: 10px; top: 10px; display: flex; gap: 6px; z-index: 2; } .im-say { padding: 10px 12px 12px; display: grid; gap: 8px; } .im-say p { margin: 0; line-height: 1.450; } .im-say .lead { font-size: 17px; font-weight: 600; line-height: 1.300; }
  .im-nums { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; padding: 4px 12px 14px; margin: 0; } .im-nums dt { color: var(--ink2); font-size: 13px; } .im-nums dd { margin: 0; font: 600 18px var(--tight); font-variant-numeric: tabular-nums; } .im-nums small { display: block; font: 400 13px var(--ui); color: var(--ink2); }
  .im-chart { padding: 8px 10px 12px; } .im-chart .seg { margin: 8px 0; flex-wrap: wrap; } .im-out .note { margin: 0 12px 10px; }
  @media (max-width: 1080px) { .im { grid-template-columns: 272px minmax(0, 1fr); grid-template-rows: minmax(0, 3fr) minmax(0, 2fr); } .im-set { grid-row: 1 / 3; } .im-out { border-left: 0; border-top: 1px solid var(--line2); } }
  @media (max-width: 740px) { .im { display: flex; flex-direction: column; overflow-y: auto; } .im-mid { order: -1; flex: none; height: 46vh; min-height: 280px; position: sticky; top: 0; z-index: 3; background: var(--panel); border-bottom: 1px solid var(--line2); } .im-set, .im-out { overflow: visible; border: 0; flex: none; } .im-foot { position: static; } }`;
  /* big forces in kN and energies in J for metric projects */
  const say = (v, q, d) => { d = d || 3; if (metric() && q === 'energy') return Math.abs(v) >= 1e4 ? +(v / 1e3).toPrecision(d) + ' kJ' : Math.abs(v) >= 0.1 || !v ? +v.toPrecision(d) + ' J' : +(v * 1e3).toPrecision(d) + ' mJ'; if (metric() && q === 'force' && Math.abs(v) >= 1e4) return +(v / 1e3).toPrecision(d) + ' kN'; if (metric() && q === 'force') return Math.round(v) + ' N'; return app.fmt(v, q, { digits: d }); };
  let el, view, box = {}, model = null, play = null, result = null, job = null, busy = false, halt = false, stamp = 0, at_ = 0, live = null;

  function mount(root) {
    if (!document.getElementById('im-css')) document.head.append(h('style', { id: 'im-css', text: CSS }));
    box.set = h('div', { class: 'im-set' }); box.out = h('div', { class: 'im-out' });
    const canvas = h('canvas', { 'aria-label': 'Picture of the impact' }), hud = h('div', { class: 'im-hud' });
    box.show = ui.segmented({ label: 'Show', options: Object.entries(SHOW).map(([k, q]) => [k, q[0]]), value: st.show, onChange: (k) => { st.show = k; paint(); } });
    box.view = h('div', { class: 'im-view' }, canvas, hud, h('div', { class: 'im-tools' }, box.show, ui.button({ label: 'Fit', onClick: () => view && view.fit() })));
    box.play = ui.button({ label: 'Play', onClick: toggle }); box.play.style.width = '64px';
    box.head = h('div', { class: 'im-head' }); box.svg = h('div', {}); box.when = h('output', {}, '0 s');
    box.track = h('div', { class: 'im-track', tabindex: 0, role: 'slider', 'aria-label': 'Time in the impact', 'aria-valuemin': 0 }, box.svg, box.head);
    const seekTo = (e) => { const r = box.track.getBoundingClientRect(); seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (count() - 1)); };
    box.track.addEventListener('pointerdown', (e) => { if (!play) return; box.track.setPointerCapture(e.pointerId); seekTo(e); });
    box.track.addEventListener('pointermove', (e) => { if (play && box.track.hasPointerCapture(e.pointerId)) seekTo(e); });
    box.track.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowRight: 1, PageDown: -10, PageUp: 10, Home: -1e9, End: 1e9 }[e.key]; if (k && play) { e.preventDefault(); seek(Math.max(0, Math.min(count() - 1, Math.round(at_) + k))); } else if (e.key === ' ') { e.preventDefault(); toggle(); } });
    box.time = h('div', { class: 'im-time' }, box.play, box.track, box.when);
    el = h('div', { class: 'im' }, box.set, h('div', { class: 'im-mid' }, box.view, box.time), box.out);
    root.append(el);
    try { view = new TR.Viewer(canvas, hud); view.setTheme(app.viewerTheme()); view.pickKind = 'none'; view.leftDrag = 'orbit'; view.ground = 'none'; view.legendSide = 'right'; view.on('frame', (f) => { if (view.playing) head(f.index); }); } catch (e) { box.view.append(ui.empty('This browser can’t show the 3D picture, but the run and its charts still work.')); }
    app.on('theme', () => { if (view) view.setTheme(app.viewerTheme()); }); app.on('units', () => { setup(); outcome(); paint(); });
    setup(); outcome(); head(0);
    app.rpc('impact.presets', {}).then((m) => { presets = m; setup(); refresh(); }).catch((e) => app.say(e.message, 'bad'));
  }

  /* ---------- left: what happens ---------- */
  function setup() {
    const c = SC[st.kind], p = P(), y = box.set.scrollTop, redo = (o) => (k, v) => { if (k === 'shape' && v in SHAPES) Object.assign(o, SHAPES[v].d); o[k] = v; if (k === 'shape' || k === 'tEnd') setup(); refresh(); };
    const sec = (title, ...kids) => h('section', {}, title ? h('h3', { text: title }) : null, ...kids), box_ = (defs, o) => h('div', { class: 'fields' }, ui.fields(defs, o, redo(o)));
    box.est = h('div', { class: 'muted', 'aria-live': 'polite' }, ''); box.run = ui.button({ label: busy ? 'Stop' : 'Run the impact', kind: busy ? '' : 'primary', onClick: () => { if (!busy) return void run(); halt = true; if (job) job.cancel(); box.est.textContent = 'Stopping…'; } }); box.bar = ui.progress(); box.bar.style.visibility = busy ? 'visible' : 'hidden';
    box.set.replaceChildren(
      h('div', { class: 'im-pick', role: 'group', 'aria-label': 'What happens' }, ...Object.entries(SC).map(([k, q]) => h('button', { type: 'button', title: q.about, 'aria-pressed': String(k === st.kind), html: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${q.icon}"/></svg><span>${q.label}</span>`, on: { click: () => { if (busy || k === st.kind) return; st.kind = k; st.auto = true; setup(); refresh(true); } } }))),
      h('p', { class: 'im-about', text: c.about }),
      ...c.objs(p).map(([, title, o]) => sec(title, box_(objFields(o, c.only), o))),
      ...(c.more ? [sec(c.more.title, box_(c.more.fields(), p))] : []),
      sec('The hit', box_(c.fields, p), st.kind === 'drop' ? h('p', { class: 'im-about muted', style: 'padding-top:0', text: `Lands at ${speedText(c.speed(p))}. The run starts just above the floor.` }) : null),
      sec('The run', h('div', { class: 'fields' }, ui.segmented({ label: 'Detail', options: [['coarse', 'Coarse'], ['medium', 'Medium'], ['fine', 'Fine']], value: st.fine, onChange: (v) => { st.fine = v; refresh(); } }),
        ui.fields([{ k: 'auto', label: 'Automatic run time', t: 'bool' }, { k: 'tEnd', label: 'Run time', t: 'num', q: 'time', min: 1e-7, show: (o) => !o.auto }], st, (k, v) => { st[k] = v; setup(); refresh(); }))),
      h('div', { class: 'im-foot' }, box.est, box.bar, box.run));
    box.set.scrollTop = y;
  }

  /* rebuild the picture and the estimate a moment after the last change */
  let timer = 0;
  let waiting = false;   // something changed since the picture and estimate were made
  function refresh(now) { clearTimeout(timer); if (!presets.length) return; stamp++; waiting = true; timer = setTimeout(prepare, now ? 0 : 350); }
  async function prepare(forRun) {
    const my = stamp; if (busy && forRun !== true) return; waiting = false;
    try {
      box.est.textContent = 'Working out the size of the run…';
      const m = await compose(); if (my !== stamp) return;
      const same = model && model.kind === st.kind; model = Object.assign(m, { kind: st.kind }); result = play = null; outcome(); track();
      if (view) { view.stop(); view.setField(null); view.setDeform(null); view.setMesh(null); view.setParts(m.G.parts.map((g) => { const p = m.d.parts.find((q) => q.id === g.id); return { id: g.id, kind: g.kind, name: p.name, color: m.d.materials.find((q) => q.id === p.mat).color, visible: true, V: Float32Array.from(g.V), T: g.T, TF: g.TF, edges: g.edges.map((e) => ({ id: e.id, P: Float32Array.from(e.P) })), verts: [] }; })); view.mode = 'geometry'; sheets(0); arrows(); if (!same) view.view('iso', { fit: true, smooth: false }); view.fit(false); }
      const e = await app.rpc('impact.estimate', { doc: m.d, id: ID }); if (my !== stamp) return;
      model.est = e; box.est.textContent = `${e.elements.toLocaleString('en-US')} elements, ${e.steps.toLocaleString('en-US')} steps over ${short(st.tEnd)}. ${about(e.seconds)}`;
    } catch (e) { if (my !== stamp || e.cancelled) return; model = null; box.est.textContent = e.message + (e.hint ? ' ' + e.hint : ''); }
  }
  const short = (t) => (t >= 1 ? +t.toPrecision(3) + ' s' : t >= 1e-3 ? +(t * 1e3).toPrecision(3) + ' ms' : +(t * 1e6).toPrecision(3) + ' µs');
  const about = (s) => (s < 5 ? 'A few seconds to run.' : s < 90 ? `About ${Math.round(s / 5) * 5} s to run.` : `About ${Math.round(s / 60)} min to run.`);

  /* the floor, wall or plates as thin sheets; driven ones move with time */
  function sheets(t) {
    if (!view || !model) return; const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (const g of model.G.parts) for (let i = 0; i < 3; i++) { b[i] = Math.min(b[i], g.bbox[i]); b[i + 3] = Math.max(b[i + 3], g.bbox[i + 3]); }
    const R = 0.75 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]), th = app.theme();
    view.setSheets(model.walls.map((w) => { const n = V.unit(w.dir), u = V.perp(n), q = V.cross(n, u), o = V.add(w.p, V.mul(n, (w.motion === 'speed' ? w.v * t : 0) - R * 2e-3)), P4 = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => V.add(o, V.add(V.mul(u, a * R), V.mul(q, c * R)))); return { pos: Float32Array.from(P4.flat()), tri: Uint32Array.from([0, 1, 2, 0, 2, 3]), color: th.ink3, alpha: 0.28 }; }));
  }
  function arrows() {
    const list = []; for (const l of model.d.analyses[0].loads) if (l.kind === 'initVel') { const g = model.G.parts.find((q) => q.id === l.scope.items[0][0]), v = [l.x, l.y, l.z], s = V.len(v); if (s > 0) list.push({ kind: 'arrow', at: mid(g.bbox), dir: V.unit(v), label: speedText(s), size: 64 }); } else if (l.kind === 'rigidWall' && l.motion === 'speed') list.push({ kind: 'arrow', at: l.p, dir: l.dir, label: speedText(l.v), size: 56 });
    view.setSymbols(list);
  }

  /* ---------- running ---------- */
  async function run() {
    if (busy) return; busy = true; halt = false; clearTimeout(timer); setup();
    const check = () => { if (halt) throw Object.assign(Error('Stopped.'), { cancelled: true }); };
    try { if (!model || model.kind !== st.kind || !model.est || waiting) await prepare(true); } catch (e) { app.say(e.message, 'bad'); }
    if (!model || halt) { busy = false; setup(); if (halt) refresh(true); return; }
    play = result = null; live = { max: { vm: 0, ep: 0, v: 0 }, force: [] }; const m = model; outcome(); track();
    try {
      const sk = await app.rpc('impact.skin', { doc: m.d, id: ID }); check(); if (view) { view.setSymbols([]); view.setMesh(sk); view.mode = 'result'; }
      live.skin = sk;
      job = app.rpc('solve', { doc: m.d, id: ID }, (p) => {
        if (p.text) box.est.textContent = p.text; if (p.pct != null) box.bar.set(p.pct);
        if (p.live) { live.force.push([p.live.t, p.live.force]); track(p.live.t); outcome(p); }
        if (p.frame) { const f = p.frame; if (f.skin && view) { view.setMesh(f.skin); view.mode = 'result'; } live.now = f; frame(f); }
      });
      setup(); box.est.textContent = 'Setting up'; const r = await job;
      const got = await app.rpc('impact.play', { id: ID }); result = r; play = got; ready();
    } catch (e) { if (e.cancelled) app.say('Stopped.'); else app.say(e.message + (e.hint ? ' ' + e.hint : ''), 'bad'); if (view && model) { view.setField(null); view.setDeform(null); view.mode = 'geometry'; } } finally { job = null; busy = false; live = result ? live : null; setup(); outcome(); if (model && model.est) box.est.textContent = result ? `Done in ${Math.max(1, Math.round(result.stats.time))} s. ${result.stats.steps.toLocaleString('en-US')} steps.` : `${model.est.steps.toLocaleString('en-US')} steps. ${about(model.est.seconds)}`; }
  }
  /* values for the picture: failed elements get -1 and are clipped away */
  function values(f, key) { if (key === 'v') { const n = f.u.length / 3, o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = Math.hypot(f.v[3 * i], f.v[3 * i + 1], f.v[3 * i + 2]); return o; } const a = f[key], o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = f.alive[i] ? a[i] : -1; return o; }
  const top = (a) => { let m = 0; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; };
  function field(v, max, label) { const [, q, title] = SHOW[st.show], u = TR.unit(q, q === 'velocity' && metric() ? 'm' : app.units); view.setField({ kind: st.show === 'v' ? 'node' : 'elem', v, min: 0, max: max > 0 ? max : 1, bands: 9, style: 'bands', unitScale: u[1], unitOffset: 0, unit: u[0], title, sub: label, digits: 3, clip: { lo: -0.5 * (max > 0 ? Math.min(1, max) : 1), hi: 1e30, hide: true } }); }
  function frame(f) { if (!view) return; const v = values(f, st.show); live.max[st.show] = Math.max(live.max[st.show], top(v)); view.setDeform({ u: f.u, scale: 1 }); field(v, live.max[st.show], short(f.t || 1e-9)); sheets(f.t); head(null, f.t); }
  function ready() { if (view) { view.setMesh(play.skin); view.mode = 'result'; } track(); paint(); at_ = 0; if (view) { view.play({ kind: 'sets', frames: play.frames, seconds: 5, loop: true, smooth: false }); label(); } }
  function paint() {
    if (!view) return; if (!play) { if (live && live.now) frame(live.now); return; }
    const on = view.playing, vs = play.sets.map((s) => values(s, st.show)), max = vs.reduce((m, v) => Math.max(m, top(v)), 0);
    play.frames = play.sets.map((s, i) => ({ u: s.u, v: vs[i], label: s.label }));
    view.setDeform({ u: play.sets[0].u, scale: 1 }); field(vs[0], max, ''); view.play({ kind: 'sets', frames: play.frames, seconds: 5, loop: true, smooth: false }); view.seek(at_); if (on) view.pause(); label();
  }

  /* ---------- time ---------- */
  const count = () => (play ? play.sets.length : 1);
  function toggle() { if (!play || !view) return; view.pause(); label(); }
  const label = () => { box.play.replaceChildren(view && view.playing ? 'Pause' : 'Play'); box.play.disabled = !play; };
  function seek(i) { at_ = i; if (view) { view.seek(Math.round(i)); } head(Math.round(i)); label(); }
  function head(i, t) { if (i != null) { at_ = i; t = play ? play.sets[i].t : 0; if (play) sheets(t); } const T = play ? play.sets[count() - 1].t : st.tEnd; box.head.style.left = `${Math.min(100, (100 * t) / T)}%`; box.when.textContent = t > 0 ? short(t) : '0 s'; box.track.setAttribute('aria-valuemax', count() - 1); box.track.setAttribute('aria-valuenow', Math.round(at_)); box.track.setAttribute('aria-valuetext', box.when.textContent); }
  /* the force history drawn as the track */
  function track() {
    const s = result ? force() : live && live.force.length > 1 ? live.force : null, T = play ? play.sets[count() - 1].t : st.tEnd; label();
    if (!s) { box.svg.innerHTML = ''; box.track.title = ''; return; }
    const m = Math.max(...s.map((q) => q[1]), 1e-30), pt = s.map(([t, f]) => `${((1000 * t) / T).toFixed(1)},${(48 - (44 * Math.max(0, f)) / m).toFixed(1)}`).join(' ');
    box.svg.innerHTML = `<svg viewBox="0 0 1000 50" preserveAspectRatio="none" aria-hidden="true"><polygon class="gone" points="0,50 ${pt} ${((1000 * s[s.length - 1][0]) / T).toFixed(1)},50"/><polyline class="edge" points="${pt}"/></svg>`; box.track.title = 'Force over time. Drag to move through the impact.';
  }
  const force = () => { const c = result.curve, q = c.wall || c.contact; if (!q) return null; return q.series[q.series.length - 1].pts.map(([t, f]) => [t, Math.abs(f)]); };

  /* ---------- right: what happened ---------- */
  function outcome(p) {
    if (p && !box.liveNums) { box.liveNums = h('dl', { class: 'im-nums' }); box.out.replaceChildren(h('h3', { text: 'So far' }), box.liveNums); }
    if (p) return void box.liveNums.replaceChildren(...pair('Moving energy', say(p.live.ke, 'energy')), ...pair('Absorbed', say(p.live.ie, 'energy')), ...pair('Force now', say(p.live.force, 'force')), ...pair('Elements lost', p.eroded || 0));
    box.liveNums = null;
    if (!result) return void box.out.replaceChildren(h('p', { class: 'im-about', text: busy ? 'Starting…' : 'Run it to see how hard it hits, what bends and whether anything breaks.' }));
    const w = words(result, model), C = result.curve, tabs = [['force', C.wall ? 'Force' : 'Contact'], ['accel', 'g'], ['speed', 'Speed'], ['energy', 'Energy']], key = { force: C.wall ? 'wall' : 'contact' }, cur = () => C[key[st.chart] || st.chart];
    const UNIT = { velocity: ' (m/s)', energy: ' (J)' }, SHORT = { force: 'Force', accel: 'Acceleration', speed: 'Speed', energy: 'Energy' }, chart = h('div', {}), draw = () => { const c = cur(); chart.replaceChildren(c ? ui.chart({ height: 210, x: { label: 'Time (ms)', q: 'none' }, y: metric() && UNIT[c.q] ? { label: SHORT[st.chart] + UNIT[c.q], q: 'none' } : { label: SHORT[st.chart], q: c.q }, series: c.series.map((s) => ({ name: s.name, pts: s.pts.map(([t, v]) => [t * 1e3, v]) })), onPick: (x) => seek(near(x / 1e3)) }) : h('p', { class: 'muted', text: 'Nothing touched during this run.' }), c && c.note ? h('p', { class: 'muted', style: 'margin:4px 0 0', text: c.note + '.' }) : ''); };
    const near = (t) => play.sets.reduce((b, s, i) => (Math.abs(s.t - t) < Math.abs(play.sets[b].t - t) ? i : b), 0);
    box.out.replaceChildren(
      h('div', { class: 'im-say' }, h('p', { class: 'lead', text: w.lead }), ...w.more.map((t) => h('p', { text: t }))),
      h('dl', { class: 'im-nums' }, ...w.nums.flatMap(([a, b, c]) => pair(a, b, c))),
      h('section', {}, h('div', { class: 'im-chart' }, ui.segmented({ label: 'Chart', options: tabs, value: st.chart, onChange: (v) => { st.chart = v; draw(); } }), chart)),
      ...(result.warnings.length ? result.warnings.map((t) => h('div', { class: 'note', style: 'margin-top:10px', text: t })) : []),
      h('div', { class: 'im-say' }, ui.button({ label: 'Open in Analyze', onClick: toAnalyze }), h('p', { class: 'muted', text: 'Takes the parts, loads and this result into the full tool.' })));
    draw();
  }
  const pair = (a, b, c) => [h('div', {}, h('dt', { text: a }), h('dd', {}, String(b), c ? h('small', { text: c }) : null))];

  /* the outcome in plain words. Kept apart so it can be tested without a page. */
  function words(r, m) {
    const I = r.impact, F = say, ps = I.parts.filter(Boolean), soft = ps.filter((p) => !p.rigid), more = [], nums = [], pc = (x) => (x < 0.01 ? (100 * x).toFixed(1) : Math.round(100 * x)) + '%';
    const broke = soft.filter((p) => p.removed), bent = soft.filter((p) => !p.removed && p.maxPlastic > 2e-3), names = (l) => l.map((p) => 'the ' + p.name.toLowerCase()).join(' and '), cap = (t) => t[0].toUpperCase() + t.slice(1), is = (l) => (l.length > 1 ? 'are' : 'is');
    let lead;
    if (m.kind === 'shoot') { const b = ps[0], v = -b.v1[2], t = m.d.parts[1].src.p.z, thru = b.move && b.move[2] < -(t + 1e-9) && v > 0 && ps[1].removed; lead = thru ? `It goes through. The projectile leaves at ${speedText(v)}.` : ps[1].removed ? 'The plate tears but stops the projectile.' : 'The plate holds.'; }
    else if (broke.length) lead = `${cap(names(broke))} ${broke.length > 1 ? 'break' : 'breaks'}.`;
    else if (bent.length) lead = `${cap(names(bent))} ${is(bent)} ${bent.every((p) => p.yielded < 0.03) ? 'dented where ' + (bent.length > 1 ? 'they' : 'it') + ' hit' : 'bent for good'}, but nothing breaks.`;
    else lead = soft.length ? 'It survives and springs back.' : 'Nothing here can deform, so only the motion is real.';
    for (const p of soft) {
      if (p.removed) more.push(`${cap(names([p]))} lost ${p.removed.toLocaleString('en-US')} of ${p.elements.toLocaleString('en-US')} elements that reached their breaking strain.`);
      if (p.maxPlastic > 2e-3 && !p.removed) more.push(`${cap(names([p]))} stretched permanently by up to ${pc(p.maxPlastic)}, with ${pc(p.yielded)} of its material past yield.`);
      if (!p.canYield && p.peakStress) { const mt = m.d.materials.find((q) => q.id === m.d.parts.find((k) => k.id === p.id).mat), lim = mt.Su || mt.Sy; if (lim && p.peakStress > lim) more.push(`${cap(names([p]))} reaches ${F(p.peakStress, 'stress')}, above its strength of ${F(lim, 'stress')}. It is modelled as elastic, so in reality it would likely break.`); }
      if (p.canYield && !p.canFail && p.maxPlastic > 0.3) more.push(`No breaking strain is set for ${names([p])}, so it can’t break here however far it stretches.`);
    }
    if (I.energy0 > 0 && m.kind !== 'crush') more.push(`${pc(Math.min(1, I.absorbed / I.energy0))} of the impact energy went into the parts.`);
    if (m.kind === 'crush') { const q = I.walls[1] || I.walls[0]; nums.push(['Peak force', F(Math.abs(q.peak), 'force'), 'at ' + short(q.t)], ['Average force', F(Math.abs(q.mean), 'force')], ['Energy absorbed', F(I.absorbed, 'energy')], ['Crushed by', F(m.walls[1].v * I.tEnd, 'length')]); }
    else {
      const w = I.walls[0], c = ps.reduce((a, b) => ((b.peakForce || 0) > (a.peakForce || 0) ? b : a), ps[0]); nums.push(['Peak force', F(w ? Math.abs(w.peak) : c.peakForce || 0, 'force'), 'at ' + short(w ? w.t : c.tForce || 0)]);
      const g = m.kind === 'shoot' ? ps[0] : ps.reduce((a, b) => (b.peakG > a.peakG ? b : a), ps[0]); nums.push(['Peak g', (g.peakG >= 1e6 ? +(g.peakG / 1e6).toPrecision(3) + ' million' : (+g.peakG.toPrecision(3)).toLocaleString('en-US')) + ' g', ps.length > 1 ? g.name : 'whole body']);
      for (const p of ps.slice(0, 2)) if (V.len(p.v0) > 0) nums.push([ps.length > 1 ? p.name + ' leaves at' : 'Leaves at', speedText(V.len(p.v1)), 'from ' + speedText(V.len(p.v0))]);
    }
    const s = soft.reduce((a, b) => (b && b.peakStress > (a ? a.peakStress : -1) ? b : a), null); if (s) nums.push(['Highest stress', F(s.peakStress, 'stress'), s.name]);
    nums.push(['Energy check', (100 * Math.abs(I.balance)).toFixed(1) + '%', 'gained or lost']);
    return { lead, more, nums };
  }

  /* ---------- hand over to the full tool ---------- */
  async function toAnalyze() {
    const m = model, r = result; if (!m) return;
    if (app.doc.parts.length && !(await ui.confirm('This takes the place of what is in the project now. Undo brings it back.', { ok: 'Replace' }))) return;
    app.edit('Bring in an impact', (d) => { for (const k of ['parts', 'materials', 'mesh', 'analyses']) d[k] = app.clone(m.d[k]); d.connections = []; d.named = []; d.coords = []; });
    try { await app.makeMesh(); if (r) { r.sig = app.sig.analysis(ID); r.mesh = app.mesh(); app.results[ID] = r; app.emit('results', ID); } } catch (e) { app.say(e.message, 'bad'); }
    app.go('analyze');
  }

  app.workspace({ id: 'impact', label: 'Impact', hint: 'Drops, crashes and collisions', keep: true, mount, unmount() { if (view) view.dispose(); view = null; }, show() { if (view) view.invalidate(); if (!model) refresh(); }, hide() { if (view && view.playing) toggle(); } });
  TR.impactUI = { state: st, scenarios: SC, compose, run, words, seek, get result() { return result; } };
})();
