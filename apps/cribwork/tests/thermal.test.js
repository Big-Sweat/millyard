/* Heat solver against closed-form answers. Run: node tests/thermal.test.js */
const TR = require('./load'), M = require('./samples'), S = TR.schema;
let bad = 0;
const near = (name, got, want, tol, abs) => { const e = abs ? Math.abs(got - want) : Math.abs(got - want) / (Math.abs(want) || 1), ok = e <= tol; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + name + ': ' + (+got).toPrecision(7) + ' target ' + (+want).toPrecision(7) + (abs ? '' : ' (' + (100 * e).toFixed(3) + '%)')); };
const is = (name, c, more) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + name + (more ? ': ' + more : '')); };
const face = (p, ...i) => ({ kind: 'face', items: i.map((q) => [p, q]) }), body = (...p) => ({ kind: 'body', items: p.map((q) => [q, 0]) });
const L = (k, o) => S.newLoad(k, o), mat = (o) => Object.assign(JSON.parse(JSON.stringify(S.library[0])), { k: 50, cp: 460, rho: 7850 }, o);
const run = (doc, mesh, type, loads, set, ctx) => { const a = S.newAnalysis(type); Object.assign(a.set, set || {}); a.loads = loads; doc.analyses = [a]; return TR.solvers[type](doc, null, mesh, a, TR.testCtx(ctx)); };
const last = (r) => r.sets[r.sets.length - 1];
/* node closest to a point */
const node = (m, p) => { let b = 0, d = 1e300; for (let i = 0; i < m.nn; i++) { const q = Math.hypot(m.X[3 * i] - p[0], m.X[3 * i + 1] - p[1], m.X[3 * i + 2] - p[2]); if (q < d) { d = q; b = i; } } return b; };
/* flat rectangle of quads: lines 0 x-, 1 x+, 2 y-, 3 y+ ; face 0 is the sheet */
function sheet(part, type, nx, ny, lx, ly, flat, x0 = 0) {
  const X = [], conn = [], quad = TR.ET[type].order === 2, id = (i, j) => i + (nx + 1) * j, mid = new Map();
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) X.push(x0 + (lx * i) / nx, (ly * j) / ny, 0);
  const md = (a, b) => { const k = Math.min(a, b) * 1e6 + Math.max(a, b); if (!mid.has(k)) { mid.set(k, X.length / 3); for (let d = 0; d < 3; d++) X.push((X[3 * a + d] + X[3 * b + d]) / 2); } return mid.get(k); };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const c = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]; conn.push(...c); if (quad) for (const [a, b] of TR.ET[type].edges) conn.push(md(c[a], c[b])); }
  const line = (pts) => { const c = []; for (let i = 0; i + 1 < pts.length; i++) { c.push(pts[i], pts[i + 1]); if (quad) c.push(md(pts[i], pts[i + 1])); } return { npl: quad ? 3 : 2, n: pts.length - 1, conn: Int32Array.from(c) }; };
  const R = (n) => Array.from({ length: n + 1 }, (_, i) => i), lines = { [part + ':0']: line(R(ny).map((j) => id(0, j))), [part + ':1']: line(R(ny).map((j) => id(nx, j))), [part + ':2']: line(R(nx).map((i) => id(i, 0))), [part + ':3']: line(R(nx).map((i) => id(i, ny))) };
  const nn = X.length / 3, ne = nx * ny, cn = Int32Array.from(conn), ft = quad ? 'quad8' : 'quad4';
  return { nn, X: Float64Array.from(X), blocks: [{ type, part, ne, conn: cn, e0: 0, flat }], facets: { [part + ':0']: { type: ft, list: [{ type: ft, n: ne, conn: cn, elem: Int32Array.from({ length: ne }, (_, i) => i), side: new Uint8Array(ne) }] } }, lines, points: {}, partNodes: { [part]: Int32Array.from({ length: nn }, (_, i) => i) }, h: { [part]: Math.max(lx / nx, ly / ny) }, stats: {}, warnings: [] };
}

(async () => {
  const Lx = 0.1, A = 0.02 * 0.02;
  for (const type of ['hex8', 'hex20', 'tet4', 'tet10', 'wedge6']) {
    const m = M.box('p', type, [5, 2, 2], [Lx, 0.02, 0.02]), d = M.doc(['p'], [mat()]);
    const r = await run(d, m, 'thermal', [L('temp', { id: 'T', scope: face('p', 0), T: 400 }), L('convection', { id: 'c', scope: face('p', 1), h: 100, T: 300 })]);
    const q = 100 / (Lx / 50 + 1 / 100);
    near(type + ' wall with convection, outer temperature', last(r).T[node(m, [Lx, 0, 0])], 300 + q / 100, 1e-6);
    near(type + ' heat through the hot face, W', last(r).react.T.Q, q * A, 1e-6);
    near(type + ' heat flux at a node', last(r).q[3 * node(m, [Lx / 2, 0.01, 0.01])], q, 1e-6);
    is(type + ' heat balance', Math.abs(r.stats.balance.error) < 1e-8 * r.stats.balance.in, 'in ' + r.stats.balance.in.toFixed(4) + ' out ' + r.stats.balance.out.toFixed(4));
  }
  { // k = 10 (1 + 0.004 (T-300)) between 300 and 600 K: Kirchhoff
    const k = { tab: [[300, 10], [600, 22]] }, m = M.box('p', 'hex20', [12, 1, 1], [Lx, 0.02, 0.02]), d = M.doc(['p'], [mat({ k })]);
    const r = await run(d, m, 'thermal', [L('temp', { id: 'a', scope: face('p', 0), T: 600 }), L('temp', { id: 'b', scope: face('p', 1), T: 300 })]);
    near('conductivity that varies: heat', last(r).react.a.Q, (16 * 300 * A) / Lx, 1e-4);
    const th = (300 * 16) / 2, x = (-10 + Math.sqrt(100 + 2 * 0.04 * th)) / 0.04; // integral of k from 300 to T = half
    near('conductivity that varies: middle temperature', last(r).T[node(m, [Lx / 2, 0, 0])] - 300, x, 1e-3);
    is('conductivity that varies: iterations', r.stats.iters < 20, r.stats.iters);
  }
  { // flux in on the left, radiation out on the right
    const m = M.box('p', 'tet10', [4, 1, 1], [Lx, 0.02, 0.02]), d = M.doc(['p'], [mat({ k: 20 })]), q = 20000;
    const r = await run(d, m, 'thermal', [L('heatFlux', { scope: face('p', 0), q }), L('radiation', { id: 'r', scope: face('p', 1), eps: 0.8, T: 300 })]);
    const T2 = (300 ** 4 + q / (0.8 * TR.sigmaSB)) ** 0.25;
    near('radiation: emitting face, K', last(r).T[node(m, [Lx, 0, 0])], T2, 1e-6); near('radiation: heated face, K', last(r).T[0], T2 + (q * Lx) / 20, 1e-6);
    is('radiation: iterations', r.stats.iters < 20, r.stats.iters);
  }
  { // uniform heating, both ends held
    const m = M.box('p', 'hex20', [8, 1, 1], [Lx, 0.02, 0.02]), d = M.doc(['p'], [mat()]), g = 1e7;
    let r = await run(d, m, 'thermal', [L('temp', { id: 'T', scope: face('p', 0, 1), T: 300 }), L('heatGen', { id: 'g', scope: body('p'), g })]);
    near('internal heating: peak rise', last(r).T[node(m, [Lx / 2, 0, 0])] - 300, (g * Lx * Lx) / (8 * 50), 1e-6); near('internal heating: total', last(r).react.g.Q, g * A * Lx, 1e-9);
    r = await run(d, m, 'thermal', [L('temp', { id: 'T', scope: face('p', 0, 1), T: 300 }), L('heatFlow', { id: 'g', scope: body('p'), Q: 400 })]);
    near('heat flow on a body: peak rise', last(r).T[node(m, [Lx / 2, 0, 0])] - 300, (1e7 * Lx * Lx) / (8 * 50), 1e-6);
    /* source that depends on position: g = 1e7 sin(pi x / L) -> T = g L^2/(pi^2 k) sin */
    r = await run(d, m, 'thermal', [L('temp', { scope: face('p', 0, 1), T: 300 }), L('heatGen', { scope: body('p'), g: { fn: '1e7*sin(pi*x/0.1)' } })]);
    near('formula heating: peak rise', last(r).T[node(m, [Lx / 2, 0, 0])] - 300, (g * Lx * Lx) / (Math.PI ** 2 * 50), 1e-3);
  }
  { // straight fin, insulated tip, thin enough to be one-dimensional
    const t = 0.002, w = 0.1, len = 0.06, h = 40, k = 180, m = M.box('p', 'hex20', [20, 1, 1], [len, w, t]), d = M.doc(['p'], [mat({ k })]);
    const r = await run(d, m, 'thermal', [L('temp', { id: 'b', scope: face('p', 0), T: 373 }), L('convection', { scope: face('p', 4, 5), h, T: 293 })]);
    const mm = Math.sqrt((2 * h) / (k * t));
    near('fin tip rise', last(r).T[node(m, [len, 0, 0])] - 293, 80 / Math.cosh(mm * len), 2e-3); near('fin heat', last(r).react.b.Q, Math.sqrt(h * 2 * w * k * w * t) * 80 * Math.tanh(mm * len), 2e-3);
    /* same fin as a shell with convection on its face (both sides = twice h) */
    const s = sheet('s', 'shl4', 24, 2, len, w), ds = M.doc(['s'], [mat({ k })]); ds.parts[0].kind = 'surface'; ds.parts[0].thick = t;
    const q = await run(ds, s, 'thermal', [L('temp', { id: 'b', scope: { kind: 'edge', items: [['s', 0]] }, T: 373 }), L('convection', { scope: face('s', 0), h: 2 * h, T: 293 })]);
    near('shell fin tip rise', last(q).T[node(s, [len, 0, 0])] - 293, 80 / Math.cosh(mm * len), 3e-3); near('shell fin heat', last(q).react.b.Q, Math.sqrt(h * 2 * w * k * w * t) * 80 * Math.tanh(mm * len), 3e-3);
  }
  { // axisymmetric pipe wall about Y
    const m = sheet('a', 'quad8', 10, 2, 0.02, 0.05, 'axi', 0.03), d = M.doc(['a'], [mat({ k: 15 })]); d.parts[0].kind = 'surface'; d.parts[0].flat = 'axi';
    const E = (i) => ({ kind: 'edge', items: [['a', i]] });
    const r = await run(d, m, 'thermal', [L('temp', { id: 'i', scope: E(0), T: 500 }), L('convection', { id: 'o', scope: E(1), h: 200, T: 300 })]);
    const R = Math.log(5 / 3) / (2 * Math.PI * 15 * 0.05) + 1 / (200 * 2 * Math.PI * 0.05 * 0.05);
    near('pipe wall heat (axisymmetric)', last(r).react.i.Q, 200 / R, 1e-4);
  }
  { // two blocks with contact conductance, meshes that don't match
    const m = M.join([M.box('a', 'hex20', [2, 2, 2], [0.05, 0.02, 0.02]), M.box('b', 'tet10', [2, 3, 3], [0.05, 0.02, 0.02], [0.05, 0, 0])]), d = M.doc(['a', 'b'], [mat()]);
    d.connections = [S.newConnection('contact', { a: face('a', 1), b: face('b', 0), tcc: 2000 })];
    let r = await run(d, m, 'thermal', [L('temp', { id: 'h', scope: face('a', 0), T: 400 }), L('temp', { id: 'c', scope: face('b', 1), T: 300 })]);
    near('contact conductance heat', last(r).react.h.Q, (100 * A) / (0.1 / 50 + 1 / 2000), 1e-3); near('heat out the far side', -last(r).react.c.Q, last(r).react.h.Q, 1e-6);
    d.connections[0].tcc = 0; r = await run(d, m, 'thermal', [L('temp', { id: 'h', scope: face('a', 0), T: 400 }), L('temp', { id: 'c', scope: face('b', 1), T: 300 })]);
    near('near-perfect contact heat', last(r).react.h.Q, (100 * A) / (0.1 / 50), 1e-3);
    d.connections = []; let msg = ''; try { await run(d, m, 'thermal', [L('temp', { scope: face('a', 0), T: 400 })]); } catch (e) { msg = e.plain ? e.message : ''; } is('floating part is explained', /Nothing sets the temperature/.test(msg), msg);
  }
  /* ---------- transient ---------- */
  { // semi-infinite solid, sudden surface temperature
    const rho = 8000, cp = 500, k = 40, a = k / (rho * cp), len = 0.1, m = M.box('p', 'hex20', [25, 1, 1], [len, 0.01, 0.01]), d = M.doc(['p'], [mat({ rho, cp, k })]);
    const erfc = (x) => { let s = 0, t = x; for (let n = 0; n < 60; n++) { s += t / (2 * n + 1); t *= (-x * x) / (n + 1); } return 1 - (2 / Math.sqrt(Math.PI)) * s; };
    for (const scheme of ['auto', 'cn', 'be']) {
      const r = await run(d, m, 'thermalT', [L('temp', { id: 's', scope: face('p', 0), T: 400 })], { t0: 300, tEnd: 30, dt: 0.02, dtMax: 5, scheme });
      for (const x of [0.012, 0.02]) near('semi-infinite (' + scheme + '), x ' + x * 1000 + ' mm rise', last(r).T[node(m, [x, 0, 0])] - 300, 100 * erfc(x / (2 * Math.sqrt(a * 30))), scheme === 'be' ? 0.025 : 4e-3);
      is('  steps', r.stats.steps < 400, r.stats.steps + ', stored ' + r.stats.energy.stored.toFixed(2) + ' J, theory ' + (2 * k * 100 * 1e-4 * Math.sqrt(30 / (Math.PI * a))).toFixed(2));
    }
  }
  { // slab cooled on both faces, Bi = 1: exact series
    const rho = 8000, cp = 500, k = 40, l = 0.02, h = k / l, a = k / (rho * cp);
    const roots = []; for (let n = 0; n < 6; n++) { let lo = n * Math.PI + 1e-9, hi = n * Math.PI + Math.PI / 2 - 1e-9; for (let i = 0; i < 80; i++) { const z = (lo + hi) / 2; z * Math.tan(z) < 1 ? (lo = z) : (hi = z); } roots.push(lo); }
    const ex = (x, Fo) => roots.reduce((s, z) => s + ((4 * Math.sin(z)) / (2 * z + Math.sin(2 * z))) * Math.exp(-z * z * Fo) * Math.cos((z * x) / l), 0);
    for (const type of ['hex8', 'hex20', 'tet10']) {
      const m = M.box('p', type, [type === 'hex8' ? 20 : 8, 1, 1], [l, 0.005, 0.005]), d = M.doc(['p'], [mat({ rho, cp, k })]), tE = (0.8 * l * l) / a;
      const r = await run(d, m, 'thermalT', [L('convection', { scope: face('p', 1), h, T: 300 })], { t0: 500, tEnd: tE, dt: tE / 400, dtMax: tE / 15 });
      near(type + ' slab cooling, centre', (last(r).T[0] - 300) / 200, ex(0, 0.8), 5e-3); near(type + ' slab cooling, surface', (last(r).T[node(m, [l, 0, 0])] - 300) / 200, ex(l, 0.8), 5e-3);
      near(type + ' heat stored equals heat in', r.stats.energy.stored, r.stats.energy.in, 5e-3);
    }
  }
  { // lumped body with an ambient that follows a table: ramp response, landing on the table rows
    const m = M.box('p', 'hex8', [2, 2, 2], [0.01, 0.01, 0.01]), d = M.doc(['p'], [mat({ k: 1e5 })]), h = 200, tau = (7850 * 460 * 0.01) / (6 * h);
    const r = await run(d, m, 'thermalT', [L('convection', { scope: face('p', 0, 1, 2, 3, 4, 5), h, T: { tab: [[0, 300], [20, 300], [30, 400]] } })], { t0: 300, tEnd: 60, dt: 0.5, dtMax: 5 });
    const y30 = 300 + 10 * (10 - tau * (1 - Math.exp(-10 / tau))), want = 400 - (400 - y30) * Math.exp(-30 / tau);
    near('lumped body, table ambient', last(r).T[0] - 300, want - 300, 5e-3); is('lands on table rows', r.sets.some((s) => Math.abs(s.t - 20) < 1e-9) && r.sets.some((s) => Math.abs(s.t - 30) < 1e-9));
  }
  { // body radiating to cold space, exact: 1/T^3 - 1/T0^3 = 3 eps sigma A t / (rho cp V)
    const m = M.box('p', 'hex8', [1, 1, 1], [0.01, 0.01, 0.01]), d = M.doc(['p'], [mat({ k: 1e5 })]);
    const r = await run(d, m, 'thermalT', [L('radiation', { scope: face('p', 0, 1, 2, 3, 4, 5), eps: 1, T: 0 })], { t0: 1200, tEnd: 200, dt: 0.5, dtMax: 20 });
    near('radiating body, K', last(r).T[0], (1200 ** -3 + (3 * TR.sigmaSB * 600 * 200) / (7850 * 460)) ** (-1 / 3), 3e-3);
  }
  { // specific heat with a sharp hump (latent heat): energy to pass it is exact
    const cp = { tab: [[300, 500], [349, 500], [350, 20500], [351, 500], [500, 500]] }, m = M.box('p', 'hex8', [1, 1, 1], [0.01, 0.01, 0.01]), d = M.doc(['p'], [mat({ cp, k: 1e5 })]);
    const mass = 7850 * 1e-6, r = await run(d, m, 'thermalT', [L('heatFlow', { scope: body('p'), Q: 10 })], { t0: 300, tEnd: (mass * (500 * 100 + 20000)) / 10, dt: 1, dtMax: 10, scheme: 'be' });
    near('latent heat hump, final K', last(r).T[0], 400, 2e-3);
  }
  { // start from a steady result
    const m = M.box('p', 'hex8', [6, 1, 1], [Lx, 0.02, 0.02]), d = M.doc(['p'], [mat()]), ld = [L('temp', { scope: face('p', 0), T: 400 }), L('temp', { scope: face('p', 1), T: 300 })];
    const r0 = await run(d, m, 'thermal', ld), a = S.newAnalysis('thermalT', { from: 'x' }); Object.assign(a.set, { tEnd: 10 }); a.loads = ld;
    const r = await TR.solvers.thermalT(d, null, m, a, TR.testCtx({ results: { x: r0 } }));
    is('starting from steady stays put', Math.max(...last(r).T.map((v, i) => Math.abs(v - last(r0).T[i]))) < 1e-6);
  }
  console.log(bad ? bad + ' FAILED' : 'all ok'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + (e.stack || e)); process.exit(1); });
