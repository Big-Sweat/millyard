/* Vibration, time history and buckling against closed-form answers. Run: node tests/dynamics.test.js */
const TR = require('./load'), M = require('./samples'), S = TR.schema, PI = Math.PI, TAU = 2 * PI;
let bad = 0;
const near = (name, got, want, tol) => { const e = Math.abs(got - want) / (Math.abs(want) || 1), ok = e <= tol; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + name + ': ' + (+got).toPrecision(6) + ' target ' + (+want).toPrecision(6) + ' (' + (100 * e).toFixed(3) + '%)'); };
const is = (name, c, more) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + name + (more !== undefined ? ': ' + more : '')); };
const face = (p, ...i) => ({ kind: 'face', items: i.map((q) => [p, q]) }), vert = (p, i) => ({ kind: 'vertex', items: [[p, i]] }), edge = (p, ...i) => ({ kind: 'edge', items: i.map((q) => [p, q]) });
const L = (k, o) => S.newLoad(k, o), mat = (o) => Object.assign(JSON.parse(JSON.stringify(S.library[0])), { E: 2e11, nu: 0.3, rho: 7850 }, o);
const E = 2e11, rho = 7850, last = (r) => r.sets[r.sets.length - 1];
/* a straight beam of nx elements along x: vertex 0 start, 1 end, edge 0 the line */
function beam(part, nx, len) {
  const X = new Float64Array(3 * (nx + 1)), conn = new Int32Array(2 * nx); for (let i = 0; i <= nx; i++) X[3 * i] = (len * i) / nx; for (let i = 0; i < nx; i++) { conn[2 * i] = i; conn[2 * i + 1] = i + 1; }
  return { nn: nx + 1, X, blocks: [{ type: 'beam2', part, ne: nx, conn, e0: 0 }], facets: {}, lines: { [part + ':0']: { npl: 2, n: nx, conn } }, points: { [part + ':0']: 0, [part + ':1']: nx }, partNodes: { [part]: Int32Array.from({ length: nx + 1 }, (_, i) => i) }, h: { [part]: len / nx }, stats: {}, warnings: [] };
}
const beamDoc = (w, h, m) => { const d = M.doc(['b'], [mat(m)]); Object.assign(d.parts[0], { kind: 'line', sec: 'rect', dims: [[w], [h]], up: [0, 0, 1] }); return d; };
/* flat shell sheet in xy: edges 0 x-, 1 x+, 2 y-, 3 y+ */
function plate(part, n, a, b) {
  const X = [], conn = [], id = (i, j) => i + (n + 1) * j; for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) X.push((a * i) / n, (b * j) / n, 0); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) conn.push(id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
  const R = Array.from({ length: n + 1 }, (_, i) => i), line = (p) => ({ npl: 2, n, conn: Int32Array.from(p.slice(1).flatMap((q, i) => [p[i], q])) }), cn = Int32Array.from(conn), nn = (n + 1) ** 2;
  return { nn, X: Float64Array.from(X), blocks: [{ type: 'shl4', part, ne: n * n, conn: cn, e0: 0 }], facets: { [part + ':0']: { type: 'quad4', list: [{ type: 'quad4', n: n * n, conn: cn, elem: Int32Array.from({ length: n * n }, (_, i) => i), side: new Uint8Array(n * n) }] } }, lines: { [part + ':0']: line(R.map((j) => id(0, j))), [part + ':1']: line(R.map((j) => id(n, j))), [part + ':2']: line(R.map((i) => id(i, 0))), [part + ':3']: line(R.map((i) => id(i, n))) }, points: {}, partNodes: { [part]: Int32Array.from({ length: nn }, (_, i) => i) }, h: { [part]: a / n }, stats: {}, warnings: [] };
}
const an = (type, loads, set, o) => { const a = S.newAnalysis(type, o); Object.assign(a.set, set || {}); a.loads = loads; return a; };
const run = (doc, mesh, a, results) => { if (!doc.analyses.includes(a)) doc.analyses.push(a); return TR.solvers[a.type](doc, null, mesh, a, TR.testCtx({ results: results || {} })); };
/* linear static answer: the real solver when it is there */
async function stat(doc, mesh, a) {
  if (!doc.analyses.includes(a)) doc.analyses.push(a); if (TR.solvers.static) return TR.solvers.static(doc, null, mesh, a, TR.testCtx());
  await TR.la.ready(); const sys = TR.fe.build(doc, null, mesh, a, TR.testCtx()), F = TR.la.factor(sys.Kmat()), t = TR.fe.endTime(a), q = F.solve(sys.load(t)); return { type: 'static', analysis: a.id, sets: [Object.assign({ t }, sys.split(sys.expand(q, t)))] };
}
const node = (m, p) => { let b = 0, d = 1e300; for (let i = 0; i < m.nn; i++) { const q = Math.hypot(m.X[3 * i] - p[0], m.X[3 * i + 1] - p[1], m.X[3 * i + 2] - p[2]); if (q < d) { d = q; b = i; } } return b; };

(async () => {
  /* ---------- modal ---------- */
  const len = 0.4, w = 0.02, h = 0.01, A = w * h, I = (w * h ** 3) / 12, bf = (bl, l, i) => ((bl * bl) / (TAU * l * l)) * Math.sqrt((E * (i || I)) / (rho * A));
  for (const [type, n] of [['hex20', [20, 2, 1]], ['tet10', [20, 1, 1]], ['hex8', [40, 2, 2]]]) {
    const m = M.box('p', type, n, [len, w, h]), d = M.doc(['p'], [mat()]), r = await run(d, m, an('modal', [L('fixed', { scope: face('p', 0) })], { nModes: 4 }));
    near(type + ' cantilever 1st bending, Hz', r.sets[0].freq, bf(1.8751041, len), 0.01); near(type + ' cantilever 2nd weak bending, Hz', r.modes.f.slice(1).reduce((a, f) => (Math.abs(f - bf(4.6940911, len)) < Math.abs(a - bf(4.6940911, len)) ? f : a)), bf(4.6940911, len), 0.012);
    near(type + ' 1st mode effective mass share', r.modes.part[0].z.r, 0.6131, 0.01); near(type + ' total mass', r.modes.total.z, rho * A * len, 1e-9);
  }
  {
    const m = M.box('p', 'hex20', [16, 2, 1], [len, w, h]), d = M.doc(['p'], [mat()]), r = await run(d, m, an('modal', [], { nModes: 8 }));
    is('free beam has 6 rigid modes', r.modes.f.slice(0, 6).every((f) => f < 1e-3 * r.modes.f[6]) && r.modes.f[6] > 100, r.modes.f.slice(0, 7).map((f) => f.toExponential(2)).join(' ')); near('free-free 1st bending, Hz', r.modes.f[6], bf(4.7300408, len), 0.01);
    near('rigid modes carry all the mass', r.modes.part.slice(0, 6).reduce((s, p) => s + p.z.r, 0), 1, 1e-6);
    const q = await run(d, m, an('modal', [L('fixed', { scope: face('p', 0) })], { nModes: 3, fMin: 300 })), q0 = await run(d, m, an('modal', [L('fixed', { scope: face('p', 0) })], { nModes: 8 })), want = q0.modes.f.filter((f) => f >= 300);
    near('lowest mode above 300 Hz', q.modes.f[0], want[0], 1e-6); near('  and the third above it', q.modes.f[2], want[2], 1e-6);
  }
  { // simply supported square plate
    const a = 0.5, t = 0.005, m = plate('s', 20, a, a), d = M.doc(['s'], [mat()]); Object.assign(d.parts[0], { kind: 'surface', thick: t });
    const r = await run(d, m, an('modal', [L('simpleSup', { scope: edge('s', 0, 1, 2, 3) })], { nModes: 4 })), D = (E * t ** 3) / (12 * (1 - 0.09)), f = (i, j) => (PI / 2) * ((i * i + j * j) / (a * a)) * Math.sqrt(D / (rho * t));
    near('simply supported plate (1,1), Hz', r.modes.f[0], f(1, 1), 0.01); near('plate (1,2), Hz', r.modes.f[1], f(1, 2), 0.015); near('plate (2,2), Hz', r.modes.f[3], f(2, 2), 0.02);
  }
  { // beam under tension: frequencies rise by sqrt(1 + N L^2 / (n^2 pi^2 EI))
    const bw = 0.02, bh = 0.004, l = 1, a = bw * bh, i = (bw * bh ** 3) / 12, N = 2000, m = beam('b', 24, l), d = beamDoc(bw, bh), sup = () => [L('disp', { scope: vert('b', 0), ux: 0, uy: 0, uz: 0 }), L('fixedRot', { scope: vert('b', 0), rx: true, ry: false, rz: false }), L('disp', { scope: vert('b', 1), ux: null, uy: 0, uz: 0 })];
    const f = (n, T) => ((n * n * PI) / (2 * l * l)) * Math.sqrt((E * i) / (rho * a)) * Math.sqrt(1 + (T * l * l) / (n * n * PI * PI * E * i));
    const st = an('static', [...sup(), L('force', { scope: vert('b', 1), by: 'comp', x: N, y: 0, z: 0 })]), rs = await stat(d, m, st);
    const r0 = await run(d, m, an('modal', sup(), { nModes: 3 })), r = await run(d, m, an('modal', sup(), { nModes: 3 }, { from: st.id }), { [st.id]: rs });
    near('pinned beam, no tension, Hz', r0.modes.f[0], f(1, 0), 2e-3); near('pinned beam, 2 kN tension, Hz', r.modes.f[0], f(1, N), 2e-3); const pickF = (v) => r.modes.f.reduce((a, q) => (Math.abs(q - v) < Math.abs(a - v) ? q : a)), stiff = ((PI / (2 * l * l)) * Math.sqrt((E * bh * bw ** 3) / 12 / (rho * a))) * Math.sqrt(1 + (12 * N * l * l) / (PI * PI * E * bh * bw ** 3));
    near('  second weak mode', pickF(f(2, N)), f(2, N), 5e-3); near('  first stiff mode', pickF(stiff), stiff, 5e-3);
  }
  /* ---------- buckling ---------- */
  {
    const bw = 0.02, bh = 0.01, l = 1, i = (bw * bh ** 3) / 12, Pe = (PI * PI * E * i) / (l * l), F = 1000, m = beam('b', 20, l), d = beamDoc(bw, bh), B = 1;
    const at = (v, o) => L('disp', { scope: vert('b', v), ...o }), rot = (v, o) => L('fixedRot', { scope: vert('b', v), rx: true, ry: false, rz: false, ...o }), push = () => L('force', { scope: vert('b', 1), by: 'comp', x: -F, y: 0, z: 0 }), fix = () => L('fixed', { scope: vert('b', 0) });
    for (const [name, sup, k] of [['fixed-free', [fix()], 0.25], ['pinned-pinned', [at(0, { ux: 0, uy: 0, uz: 0 }), rot(0), at(1, { uy: 0, uz: 0 })], 1], ['fixed-pinned', [fix(), at(1, { uy: 0, uz: 0 })], 2.0457], ['fixed-fixed', [fix(), at(1, { uy: 0, uz: 0 }), rot(1, { ry: true, rz: true })], 4]]) {
      const st = an('static', [...sup, push()]), rs = await stat(d, m, st), r = await run(d, m, an('buckling', [], { nModes: 2 }, { from: st.id }), { [st.id]: rs });
      near('column ' + name + ', load N', r.sets[0].factor * F, k * Pe, 5e-3);
    }
    const st = an('static', [fix(), L('force', { scope: vert('b', 1), by: 'comp', x: F, y: 0, z: 0 })]), rs = await stat(d, m, st); let msg = ''; try { await run(d, m, an('buckling', [], {}, { from: st.id }), { [st.id]: rs }); } catch (e) { msg = e.plain ? e.message : String(e); }
    is('pulling does not buckle, and says so', /don’t cause buckling/.test(msg), msg); const r = await run(d, m, an('buckling', [], { nModes: 1, negative: true }, { from: st.id }), { [st.id]: rs }); near('  reversed load factor', r.sets[0].factor * F, -0.25 * Pe, 5e-3);
    const ms = M.box('p', 'hex20', [16, 2, 1], [0.4, 0.02, 0.01]), ds = M.doc(['p'], [mat()]), s2 = an('static', [L('fixed', { scope: face('p', 0) }), L('force', { scope: face('p', 1), by: 'comp', x: -F, y: 0, z: 0 })]), q2 = await stat(ds, ms, s2), b2 = await run(ds, ms, an('buckling', [], { nModes: 1 }, { from: s2.id }), { [s2.id]: q2 });
    near('solid cantilever column, load N', b2.sets[0].factor * F, (PI * PI * E * I) / (4 * 0.16), 0.01);
  }
  /* ---------- one-mass oscillator: light rod with a tip mass, pushed along its length ---------- */
  const mass = 2, rl = 0.5, rw = 0.01, ke = (E * rw * rw) / rl, fn = Math.sqrt(ke / mass) / TAU, wn = TAU * fn;
  const osc = () => { const m = beam('b', 1, rl), d = beamDoc(rw, rw, { rho: 1e-3 }); d.connections = [S.newConnection('pointMass', { a: vert('b', 1), m: mass })]; return [d, m, [L('fixed', { id: 'fix', scope: vert('b', 0) }), L('disp', { id: 'g', scope: vert('b', 1), uy: 0, uz: 0 })]]; };
  {
    const [d, m, sup] = osc(), F = 100, z = 0.03; near('rod with a mass, Hz', (await run(d, m, an('modal', sup, { nModes: 1 }))).modes.f[0], fn, 1e-4);
    const amp = (r) => 1 / Math.hypot(1 - r * r, 2 * z * r), R = {};
    for (const method of ['msup', 'full']) {
      const r = await run(d, m, an('harmonic', [...sup, L('force', { id: 'f', scope: vert('b', 1), by: 'comp', x: F, y: 0, z: 0 })], { f0: 0.5 * fn, f1: 1.5 * fn, nf: 21, method, zeta: z, nModes: 1 })); R[method] = r;
      for (const k of [0, 10, 20]) { const s = r.sets[k]; near('harmonic ' + method + ' at ' + (s.freq / fn).toFixed(2) + ' fn', Math.hypot(s.u[3], s.ui[3]), (F / ke) * amp(s.freq / fn), method === 'full' ? 3e-3 : 1e-4); }
      const s = r.sets[10]; near('  phase at resonance, deg', (Math.atan2(s.ui[3], s.u[3]) * 180) / PI, -90, 1e-3); near('  support force at resonance, N', Math.hypot(s.react.fix.F[0], s.react.fix.Fi[0]), F * Math.hypot(1, 2 * z) / (2 * z), 5e-3);
    }
    const r = await run(d, m, an('harmonic', [...sup, L('baseExc', { dir: [1, 0, 0], a: 9.80665 })], { f0: fn, f1: 1.6 * fn, nf: 2, method: 'msup', zeta: z, nModes: 1 }));
    for (const s of r.sets) { const q = s.freq / fn; near('base shake, absolute acceleration at ' + q.toFixed(2) + ' fn, g', (Math.hypot(s.u[3], s.ui[3]) * (TAU * s.freq) ** 2) / 9.80665, Math.hypot(1, 2 * z * q) * amp(q), 1e-4); }
    /* the same shake as a moving support */
    const mv = [L('disp', { scope: vert('b', 0), ux: { fn: '0.001' }, uy: 0, uz: 0 }), L('fixedRot', { scope: vert('b', 0) }), sup[1]], rv = await run(d, m, an('harmonic', mv, { f0: 1.6 * fn, f1: 1.6 * fn, nf: 1, method: 'full', zeta: z })), rm = await run(d, m, an('harmonic', mv, { f0: 1.6 * fn, f1: 1.6 * fn, nf: 1, method: 'msup', nModes: 1, zeta: z }));
    near('moving support, full: movement passed on', Math.hypot(rv.sets[0].u[3], rv.sets[0].ui[3]) / 0.001, Math.hypot(1, 2 * z) / Math.hypot(1 - 2.56, 2 * z), 2e-3); near('moving support, mode superposition agrees', Math.hypot(rm.sets[0].u[3], rm.sets[0].ui[3]), Math.hypot(rv.sets[0].u[3], rv.sets[0].ui[3]), 5e-3);
    const cl = await run(d, m, an('harmonic', [...sup, L('force', { scope: vert('b', 1), by: 'comp', x: F, y: 0, z: 0 })], { f0: 1, f1: 3 * fn, nf: 20, spacing: 'cluster', zeta: 0.01, nModes: 1 })); is('clustered points include the mode', cl.sets.some((s) => Math.abs(s.freq - fn) < 1e-3 * fn), cl.sets.length + ' points');
  }
  { // solid cantilever: both methods agree away from and near resonance, with few modes
    const m = M.box('p', 'hex20', [10, 1, 1], [0.2, 0.02, 0.01]), d = M.doc(['p'], [mat()]), ld = [L('fixed', { id: 's', scope: face('p', 0) }), L('force', { scope: face('p', 1), by: 'comp', x: 300, y: 0, z: 50 })], tip = node(m, [0.2, 0.02, 0.01]);
    const a = await run(d, m, an('harmonic', ld, { f0: 50, f1: 1500, nf: 8, method: 'msup', nModes: 6, zeta: 0, beta: 1e-5 })), b = await run(d, m, an('harmonic', ld, { f0: 50, f1: 1500, nf: 8, method: 'full', zeta: 0, beta: 1e-5 })); let e = 0;
    a.sets.forEach((s, i) => { for (const c of [0, 2]) { const q = b.sets[i], x = Math.hypot(s.u[3 * tip + c], s.ui[3 * tip + c]), y = Math.hypot(q.u[3 * tip + c], q.ui[3 * tip + c]); e = Math.max(e, Math.abs(x - y) / y); } }); is('solid: superposition with 6 modes agrees with full, axial and bending', e < 0.01, (100 * e).toFixed(3) + '% apart at worst');
  }
  /* ---------- random and spectrum ---------- */
  {
    const [d, m, sup] = osc(), z = 0.02, W = 0.05, tab = [[1, W], [20 * fn, W]], r = await run(d, m, an('random', [...sup, L('psdIn', { dir: [1, 0, 0], tab })], { nModes: 1, zeta: z }));
    /* exact for a band-limited flat input, next to Miles' equation for an unlimited one */
    near('random: tip acceleration vs Miles, g rms', r.sets[0].a[3] / 9.80665, Math.sqrt((PI / 2) * fn * (1 / (2 * z)) * W), 0.01); near('random: tip movement rms', r.sets[0].u[3], (9.80665 * Math.sqrt((PI / 2) * fn * (1 / (2 * z)) * W)) / (wn * wn), 0.01);
    near('random: axial stress rms', r.sets[0].svm[1], (mass * 9.80665 * Math.sqrt((PI / 2) * fn * (1 / (2 * z)) * W)) / (rw * rw), 0.01); near('random: 3 sigma is three times', r.sets[2].svm[1], 3 * r.sets[0].svm[1], 1e-12); near('random: base point rides along, g rms', r.sets[0].a[0] / 9.80665, Math.sqrt(W * (20 * fn - 1)), 1e-3);
    const c = r.rpsd({ nodes: [1], field: 'a', comp: 'x' }); near('random: area under the response curve', c.rms, r.sets[0].a[3], 0.01); near('random: peak of the response curve', Math.max(...c.psd), W * 9.80665 ** 2 * (1 + 4 * z * z) / (4 * z * z), 2e-3); near('random: stress curve area', r.rpsd({ nodes: [1], field: 's' }).rms, r.sets[0].svm[1], 0.02);
    const sp = L('spectrumIn', { dir: [1, 0, 0], vals: 'accel', tab: [[1, 5], [fn, 20], [10 * fn, 20]] }), q = await run(d, m, an('spectrum', [...sup, sp], { nModes: 1 })); near('spectrum: one-mass movement', q.sets[0].u[3], 20 / wn ** 2, 1e-3); near('spectrum: stress', q.sets[0].svm[1], (mass * 20) / (rw * rw), 2e-3);
    for (const [vals, v] of [['vel', 20 / wn], ['disp', 20 / wn ** 2]]) near('spectrum given as ' + vals + ': same movement', (await run(d, m, an('spectrum', [...sup, L('spectrumIn', { dir: [1, 0, 0], vals, tab: [[1, v], [10 * fn, v]] })], { nModes: 1 }))).sets[0].u[3], 20 / wn ** 2, 1e-3);
  }
  { // cantilever beam under a flat spectrum: first mode gives 1.566 Sa/w1^2 at the tip
    const bw = 0.02, bh = 0.01, l = 0.5, m = beam('b', 20, l), d = beamDoc(bw, bh), Sa = 30, w1 = 1.8751041 ** 2 * Math.sqrt((E * bw * bh ** 3) / 12 / (rho * bw * bh * l ** 4)), ld = (dir) => L('spectrumIn', { dir, vals: 'accel', tab: [[1, Sa], [1e5, Sa]] }), fx = L('fixed', { scope: vert('b', 0) });
    const one = await run(d, m, an('spectrum', [fx, ld([0, 0, 1])], { nModes: 1 })), tip = 3 * 20; near('spectrum: cantilever tip, first mode', one.sets[0].u[tip + 2], (1.5660 * Sa) / (w1 * w1), 5e-3);
    const R = {}; for (const combine of ['srss', 'cqc', 'abs']) R[combine] = (await run(d, m, an('spectrum', [fx, ld([0, 0, 1])], { nModes: 10, combine, zeta: 0.05 }))).sets[0]; is('spectrum: absolute sum is the largest', R.abs.u[tip + 2] > R.srss.u[tip + 2] && R.abs.svm[0] > R.srss.svm[0]); near('spectrum: CQC equals SRSS for well separated modes', R.cqc.u[tip + 2], R.srss.u[tip + 2], 0.01);
    const two = (await run(d, m, an('spectrum', [fx, ld([0, 0, 1]), ld([0, 1, 0])], { nModes: 10 }))).sets[0], y = (await run(d, m, an('spectrum', [fx, ld([0, 1, 0])], { nModes: 10 }))).sets[0]; near('spectrum: two directions add as squares (stress)', two.svm[0], Math.hypot(R.srss.svm[0], y.svm[0]), 1e-6);
    const mm = await run(d, m, an('spectrum', [fx, ld([0, 0, 1])], { nModes: 1, missing: true })); is('spectrum: missing mass adds a little', mm.sets[0].svm[0] > one.sets[0].svm[0] && mm.sets[0].svm[0] < 1.3 * one.sets[0].svm[0], (mm.sets[0].svm[0] / one.sets[0].svm[0]).toFixed(4));
  }
  /* ---------- time history ---------- */
  {
    const F = 100, T = 1 / fn, z = 0.05, be = (2 * z) / wn, wd = wn * Math.sqrt(1 - z * z), step = (t) => (F / ke) * (1 - Math.exp(-z * wn * t) * (Math.cos(wd * t) + ((z * wn) / wd) * Math.sin(wd * t)));
    for (const method of ['full', 'msup']) {
      const [d, m, sup] = osc(), r = await run(d, m, an('transient', [...sup, L('force', { scope: vert('b', 1), by: 'comp', x: F, y: 0, z: 0 })], { tEnd: 3 * T, dt: T / 100, method, nModes: 1, numDamp: 0, beta: be })); let e = 0; for (const s of r.sets) e = Math.max(e, Math.abs(s.u[3] - step(s.t)));
      is('step on a damped oscillator, ' + method + ': whole history', e < (method === 'full' ? 8e-3 : 1e-5) * (F / ke), 'largest error ' + ((100 * e) / (F / ke)).toFixed(4) + '% of static'); near('  first peak', Math.max(...r.sets.map((s) => s.u[3])), step(PI / wd), 1e-3); near('  support force at the end', r.sets[r.sets.length - 1].react.fix.F[0], -(ke * last(r).u[3] + be * ke * last(r).v[3]), 1e-6);
    }
    { // free vibration from a starting velocity: energy stays put without damping
      const [d, m, sup] = osc(), v = 0.3, r = await run(d, m, an('transient', sup, { tEnd: 5 * T, dt: T / 60, numDamp: 0, v0: [v, 0, 0] })), amp = Math.max(...r.sets.map((s) => Math.abs(s.u[3]))), En = r.curve.kinetic.map((k, i) => k[1] + r.curve.strain[i][1]);
      near('starting velocity: amplitude', amp, v / wn, 2e-3); is('starting velocity: energy kept', Math.max(...En) - Math.min(...En) < 1e-9 * En[0], En[0].toFixed(5) + ' J'); let c = 0; for (let i = 1; i < r.sets.length; i++) if (r.sets[i - 1].u[3] > 0 && r.sets[i].u[3] <= 0) { const p = r.sets[i - 1], q = r.sets[i]; c = p.t + ((q.t - p.t) * p.u[3]) / (p.u[3] - q.u[3]); } near('  last downward zero crossing, periods', c / T, 4.5, 3e-3);
    }
    { // automatic steps on a ramped load that ends at a table row
      const [d, m, sup] = osc(), tr = 2.5 * T, r = await run(d, m, an('transient', [...sup, L('force', { scope: vert('b', 1), by: 'comp', x: { tab: [[0, 0], [tr, F]] }, y: 0, z: 0 })], { tEnd: 5 * T, dt: T / 10, autoDt: true, numDamp: 0 })), ex = (t) => (F / ke) * (t < tr ? t / tr - Math.sin(wn * t) / (wn * tr) : 1 - (Math.sin(wn * t) - Math.sin(wn * (t - tr))) / (wn * tr));
      let e = 0; for (const s of r.sets) e = Math.max(e, Math.abs(s.u[3] - ex(s.t))); is('automatic steps on a ramp', e < 0.03 * (F / ke) && r.sets.some((s) => Math.abs(s.t - tr) < 1e-12), r.stats.steps + ' steps, error ' + ((100 * e) / (F / ke)).toFixed(2) + '%');
    }
    { // support moved by a table, against the same motion as a base acceleration
      const [d, m, sup] = osc(), a0 = 5, tE = 2 * T, mv = [L('disp', { scope: vert('b', 0), ux: { fn: '0.5*' + a0 + '*t^2' }, uy: 0, uz: 0 }), L('fixedRot', { scope: vert('b', 0) }), sup[1]], r1 = await run(d, m, an('transient', mv, { tEnd: tE, dt: T / 200, numDamp: 0 })), r2 = await run(d, m, an('transient', [...sup, L('baseExc', { dir: [1, 0, 0], a: a0 })], { tEnd: tE, dt: T / 200, numDamp: 0 }));
      let e = 0; r1.sets.forEach((s, i) => { e = Math.max(e, Math.abs(s.u[3] - s.u[0] - r2.sets[i].u[3])); }); is('moving support equals base acceleration', e < 0.02 * (a0 / wn ** 2), ((100 * e) / (a0 / wn ** 2)).toFixed(3) + '% of static'); near('  peak stretch is twice static', Math.max(...r2.sets.map((s) => -s.u[3])), (2 * a0) / wn ** 2, 1e-3);
    }
  }
  { // solid beam hit by a sudden tip force: superposition against direct steps
    const m = M.box('p', 'hex20', [10, 1, 1], [0.2, 0.02, 0.01]), d = M.doc(['p'], [mat()]), ld = [L('fixed', { id: 's', scope: face('p', 0) }), L('force', { scope: face('p', 1), by: 'comp', x: 0, y: 0, z: 50 })], tip = 3 * node(m, [0.2, 0.02, 0.01]) + 2, T = 1 / 204;
    const a = await run(d, m, an('transient', ld, { tEnd: 1.5 * T, dt: T / 200, method: 'full', numDamp: 0.05 })), b = await run(d, m, an('transient', ld, { tEnd: 1.5 * T, dt: T / 200, method: 'msup', nModes: 10 })), us = (50 * 0.2 ** 3) / ((3 * E * 0.02 * 0.01 ** 3) / 12); let e = 0; a.sets.forEach((s, i) => (e = Math.max(e, Math.abs(s.u[tip] - b.sets[i].u[tip]))));
    is('solid beam, sudden load: both methods agree', e < 0.015 * us, ((100 * e) / us).toFixed(3) + '% of static'); near('  dynamic magnification close to 2', Math.max(...b.sets.map((s) => s.u[tip])) / us, 2, 0.03);
  }
  if (TR.post) { // heated bar between two walls, settled by damping: stress is -E alpha dT, and nothing when it is free to grow
    const m = M.box('p', 'hex20', [6, 1, 1], [0.1, 0.02, 0.02]), al = 1.2e-5, dT = 50, d = M.doc(['p'], [mat({ alpha: al, Tref: 295.15 })]), mid = node(m, [0.05, 0.01, 0.02]), heat = L('tempLoad', { T: 295.15 + dT }), yz = [L('disp', { scope: face('p', 2), uy: 0 }), L('disp', { scope: face('p', 4), uz: 0 })];
    for (const method of ['full', 'msup']) for (const [name, hold, want] of [['held at both ends', [0, 1], -E * al * dT], ['held at one end', [0], 0]]) {
      const a = an('transient', [L('disp', { scope: face('p', ...hold), ux: 0 }), ...yz, heat], { tEnd: 4e-3, dt: 2e-5, beta: 2e-5, method, nModes: 8 }), r = await run(d, m, a), k = r.sets.length - 1, v = TR.post.field(d, null, m, r, 's.xx', { set: k }).v[mid];
      if (want) near('heated bar ' + name + ', ' + method + ': stress', v, want, 2e-3); else is('heated bar ' + name + ', ' + method + ': no stress', Math.abs(v) < 2e-3 * E * al * dT, v.toExponential(2) + ' Pa'); is('  temperatures kept', r.sets.every((s) => s.T && s.T.length === m.nn));
    }
  }
  if (TR.statics && TR.statics.Model && TR.el.nl) {
    { // bar let go level from a hinge: a quarter swing takes 1.8541 sqrt(2L / 3g), and speed at the bottom follows from energy
      const l = 0.3, m = M.box('p', 'hex20', [6, 1, 1], [l, 0.02, 0.02]), d = M.doc(['p'], [mat()]), on = []; for (let i = 0; i < m.nn; i++) if (m.X[3 * i] < 1e-9 && m.X[3 * i + 2] < 1e-9) on.push(i); on.sort((a, b) => m.X[3 * a + 1] - m.X[3 * b + 1]); m.lines['p:20'] = { npl: 3, n: 1, conn: Int32Array.of(on[0], on[2], on[1]) };
      const end = node(m, [l, 0, 0]), T4 = 1.8540747 * Math.sqrt((2 * l) / (3 * TR.g0)), r = await run(d, m, an('transient', [L('disp', { scope: edge('p', 20), ux: 0, uy: 0, uz: 0 }), L('gravity', { dir: [0, 0, -1] })], { tEnd: 1.1 * T4, dt: T4 / 60, large: true, numDamp: 0.05 })); let t = 0;
      for (let i = 1; i < r.sets.length; i++) { const a = r.sets[i - 1], b = r.sets[i], xa = l + a.u[3 * end], xb = l + b.u[3 * end]; if (xa > 0 && xb <= 0) t = a.t + ((b.t - a.t) * xa) / (xa - xb); }
      near('swinging bar: time to the bottom, s', t, T4, 0.02); is('swinging bar: keeps its length', r.ok && r.sets.every((s) => Math.abs(Math.hypot(l + s.u[3 * end], s.u[3 * end + 2]) / l - 1) < 2e-3), r.stats.steps + ' steps, ' + r.stats.iters + ' iterations'); near('swinging bar: top speed, m/s', Math.max(...r.sets.map((s) => Math.hypot(s.v[3 * end], s.v[3 * end + 2]))), Math.sqrt(3 * TR.g0 * l * 1), 0.05);
    }
    { // small loads: the Newton path gives the linear answer
      const m = M.box('p', 'hex20', [5, 1, 1], [0.2, 0.02, 0.01]), d = M.doc(['p'], [mat()]), ld = [L('fixed', { scope: face('p', 0) }), L('force', { scope: face('p', 1), by: 'comp', x: 0, y: 0, z: 1 })], tip = 3 * node(m, [0.2, 0, 0]) + 2, o = { tEnd: 4e-3, dt: 1e-4 }, a = await run(d, m, an('transient', ld, { ...o })), b = await run(d, m, an('transient', ld, { ...o, large: true, tolF: 1e-6 })); let e = 0, top = 0; a.sets.forEach((s, i) => { e = Math.max(e, Math.abs(s.u[tip] - b.sets[i].u[tip])); top = Math.max(top, Math.abs(s.u[tip])); }); is('small loads: Newton path equals linear', e < 2e-3 * top, ((100 * e) / top).toFixed(4) + '%');
    }
    if (TR.contact) { // rod hitting a held block end on: pushes with rho c v A for 2L/c, then leaves with the speed it came with
      const l = 0.1, w2 = 0.01, v = 1, c = Math.sqrt(E / rho), tc = (2 * l) / c, m = M.join([M.box('r', 'hex8', [30, 1, 1], [l, w2, w2], [0, 0, 0]), M.box('g', 'hex8', [1, 1, 1], [0.01, w2, w2], [-0.01, 0, 0])]), d = M.doc(['r', 'g'], [mat({ nu: 0 })]); d.connections = [S.newConnection('contact', { id: 'c', a: face('r', 0), b: face('g', 1), type: 'frictionless' })];
      const a = an('transient', [L('fixed', { id: 'w', scope: { kind: 'body', items: [['g', 0]] } }), L('disp', { scope: face('r', 2, 3), uy: 0 }), L('disp', { scope: face('r', 4, 5), uz: 0 })], { tEnd: 1.6 * tc, dt: tc / 80, numDamp: 0.1, v0: [-v, 0, 0] }), r = await run(d, m, a), nr = 31 * 4, mv = (s) => { let q = 0; for (let i = 0; i < nr; i++) q += (s.v[3 * i] * (m.X[3 * i] < 1e-9 || m.X[3 * i] > l - 1e-9 ? 0.5 : 1)) / (30 * 4); return q; };
      const push = (s) => Math.abs(s.react.w.F[0]), hit = r.sets.filter((s) => s.t > 0.25 * tc && s.t < 0.75 * tc), avg = hit.reduce((q, s) => q + push(s), 0) / hit.length; near('rod impact: push, N', avg, rho * c * v * w2 * w2, 0.03); near('rod impact: speed after', mv(last(r)), v, 0.04); is('rod impact: lets go', r.ok && push(last(r)) < 0.01 * avg, r.stats.steps + ' steps'); let J = 0; for (let i = 1; i < r.sets.length; i++) J += ((push(r.sets[i]) + push(r.sets[i - 1])) / 2) * (r.sets[i].t - r.sets[i - 1].t); near('rod impact: impulse, N s', J, 2 * rho * l * w2 * w2 * v, 0.04);
    }
  }
  console.log(bad ? bad + ' FAILED' : 'all ok'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + (e.stack || e) + (e.hint ? '\n' + e.hint : '')); process.exit(1); });
