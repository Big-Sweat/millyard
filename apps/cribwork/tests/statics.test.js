/* Assembly, supports, loads, connections and static solutions against closed-form answers. Run: node tests/statics.test.js */
const TR = require('./load'), S = require('./samples'), Sc = TR.schema, V = TR.v3;
let bad = 0;
const near = (name, got, want, tol, abs) => { const e = Math.abs(got - want) / (abs || Math.abs(want) || 1), ok = e <= tol; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${(+got).toPrecision(6)} (want ${(+want).toPrecision(6)}, off ${(100 * e).toPrecision(2)}%)`); };
const yes = (name, ok, more) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${more ? ': ' + more : ''}`); };
const face = (p, ...f) => ({ kind: 'face', items: f.map((i) => [p, i]) }), edge = (p, ...f) => ({ kind: 'edge', items: f.map((i) => [p, i]) });
let k = 0; const L = (kind, o) => Sc.newLoad(kind, Object.assign({ id: kind + k++ }, o));
const st = (loads, set, over) => Sc.newAnalysis('static', Object.assign({ id: 'a' + k++, loads, set: Object.assign(Sc.defaults(Sc.analysis.static), set) }, over));
/* hand meshes go through the simple picker, never the real one */
const run = async (doc, mesh, a, ctx) => { const keep = TR.mesh.pick; TR.mesh.pick = S.pick; try { if (!doc.analyses.includes(a)) doc.analyses.push(a); return await TR.solve(doc, null, mesh, a.id, TR.testCtx(ctx)); } finally { TR.mesh.pick = keep; } };
const last = (r) => r.sets[r.sets.length - 1];
/* area-average displacement of a face */
const mean = (mesh, r, key, s) => { const m = [0, 0, 0]; let W = 0; TR.fe.eachFacetGP(mesh.X, mesh.facets[key].list, (x, n, w, N, q, g, e, c) => { W += w; for (let i = 0; i < c; i++) for (let d = 0; d < 3; d++) m[d] += w * N[q + i] * (s || last(r)).u[3 * g.conn[e * c + i] + d]; }); return m.map((v) => v / W); };
/* part of a ring from a box: face 0 bore, 1 outside, 2 and 3 the cuts, 4 and 5 the ends */
const ring = (part, type, n, ri, ro, h, ang = Math.PI / 2, z0 = 0) => { const m = S.box(part, type, n, [1, 1, 1]); for (let i = 0; i < m.nn; i++) { const r = ri + (ro - ri) * m.X[3 * i], t = ang * m.X[3 * i + 1]; m.X[3 * i + 2] = z0 + h * m.X[3 * i + 2]; m.X[3 * i] = r * Math.cos(t); m.X[3 * i + 1] = r * Math.sin(t); } return m; };
/* flat grid of shells or 2D elements: edges 0 bottom, 1 right, 2 top, 3 left */
const grid = (part, type, [nx, ny], [lx, ly], o = [0, 0, 0]) => {
  const E = TR.ET[type], quad = E.order === 2, P = [], conn = [], el = [], id = (i, j) => i + (nx + 1) * j;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) P.push(o[0] + (lx * i) / nx, o[1] + (ly * j) / ny, o[2]);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const q = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)]; if (E.nc === 4) el.push(q); else el.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]); }
  const mid = new Map(); for (const c of el) { conn.push(...c); if (quad) for (const [a, b] of E.edges) { const p = Math.min(c[a], c[b]), q = Math.max(c[a], c[b]), key = p * 1e6 + q; if (!mid.has(key)) { mid.set(key, P.length / 3); for (let z = 0; z < 3; z++) P.push((P[3 * p + z] + P[3 * q + z]) / 2); } conn.push(mid.get(key)); } }
  const nn = P.length / 3, npl = quad ? 3 : 2, lines = {}, e = 1e-9, on = [(q) => P[3 * q + 1] < o[1] + e, (q) => P[3 * q] > o[0] + lx - e, (q) => P[3 * q + 1] > o[1] + ly - e, (q) => P[3 * q] < o[0] + e];
  on.forEach((t, f) => { const c = []; el.forEach((n, i) => E.edges.forEach(([a, b], s) => { if (t(n[a]) && t(n[b])) { c.push(n[a], n[b]); if (quad) c.push(conn[i * E.npe + E.nc + s]); } })); lines[part + ':' + f] = { n: c.length / npl, conn: Int32Array.from(c), npl }; });
  const ft = { shl4: 'quad4', shl3: 'tri3' }[type] || type;
  return { nn, X: Float64Array.from(P), blocks: [{ type, part, ne: el.length, conn: Int32Array.from(conn), e0: 0 }], facets: { [part + ':0']: { type: ft, list: [{ type: ft, n: el.length, conn: Int32Array.from(conn), elem: Int32Array.from(el, (_, i) => i), side: new Uint8Array(el.length) }] } }, lines, points: {}, partNodes: { [part]: Int32Array.from({ length: nn }, (_, i) => i) }, h: { [part]: lx / nx }, stats: {}, warnings: [] };
};
const join = (ms) => { const m = S.join(ms); let s = 0; for (const q of ms) { for (const f in q.lines) m.lines[f] = { ...q.lines[f], conn: q.lines[f].conn.map((i) => i + s) }; s += q.nn; } return m; };
module.exports = { TR, S, Sc, near, yes, face, edge, L, st, run, last, mean, ring, grid, join, failed: () => bad };
if (require.main !== module) return;

(async () => {
  await TR.la.ready();
  const E = 2e11, I = 0.02 ** 4 / 12, EI = E * I, box = S.box('p1', 'hex20', [6, 2, 2], [0.1, 0.02, 0.02]), A0 = face('p1', 0), A1 = face('p1', 1), sides = [L('frictionless', { scope: face('p1', 2, 4) })];
  const solve = async (loads, conns, set, nu) => { const doc = S.doc(['p1']); if (nu != null) doc.materials[0].nu = nu; doc.connections = conns || []; const a = st(loads, set), r = await run(doc, box, a); r.F = (i) => last(r).react[loads[i].id]; return r; };
  let r;
  /* supports and loads */
  r = await solve([...sides, L('frictionless', { scope: A0 }), L('force', { scope: A1, mag: 4e4, dir: [1, 0, 0] })]); near('bar, end displacement', mean(box, r, 'p1:1')[0], 1e8 * 0.1 / E, 1e-8);
  r = await solve([L('fixed', { scope: A0 }), L('force', { scope: A1, mag: 100 })], [], {}, 0); near('cantilever tip (with shear)', mean(box, r, 'p1:1')[2], -100 * (1e-3 / (3 * EI) + 0.1 / ((5 / 6) * (E / 2) * 4e-4)), 0.003); near('  reaction force', r.F(0).F[2], 100, 1e-8); near('  reaction moment', r.F(0).M[1], -10, 1e-8);
  r = await solve([L('fixed', { scope: A0 }), L('gravity', {})], [Sc.newConnection('pointMass', { id: 'm', a: A1, m: 2 })]); near('gravity reaction = weight + point mass', r.F(0).F[2], (7850 * 4e-5 + 2) * TR.g0, 1e-9);
  for (const behave of ['deform', 'rigid']) { r = await solve([L('fixed', { scope: A0 }), L('remoteForce', { scope: A1, at: [0.2, 0.01, 0.01], mag: 100, behave })]); near(`remote force, ${behave}: moment at the wall`, r.F(0).M[1], -20, 1e-8); near('  tip', mean(box, r, 'p1:1')[2], -100 * (1e-3 / 3 + 1e-3 / 2) / EI, 0.015); }
  r = await solve([L('fixed', { scope: A0 }), L('moment', { scope: A1, mag: 10, dir: [0.6, 0, 0.8] })]); near('moment on a face: torsion', r.F(0).M[0], -6, 1e-7); near('  bending', r.F(0).M[2], -8, 1e-7); near('  no net force', V.len(r.F(0).F), 0, 1e-6);
  r = await solve([L('fixed', { scope: A0 }), L('remoteDisp', { scope: A1, uz: -1e-4 })]); near('remote displacement, average motion', mean(box, r, 'p1:1')[2], -1e-4, 1e-9); near('  force it takes', r.F(1).F[2], -r.F(0).F[2], 1e-8);
  r = await solve([L('fixed', { scope: A0 }), L('pressure', { scope: face('p1', 5), p: { fn: '1e6*x/0.1' } })]); near('pressure by formula', r.F(0).F[2], 1000, 1e-9);
  r = await solve([L('fixed', { scope: A0 }), L('hydro', { scope: A1, surf: [0, 0, 0.02] })]); near('hydrostatic', r.F(0).F[0], 1000 * TR.g0 * 0.01 * 4e-4, 1e-9);
  r = await solve([L('fixed', { scope: A0 }), L('rotvel', { w: 1000 })]); near('spinning bar', r.F(0).F[0], -7850 * 4e-4 * 1e6 * 0.01 / 2, 1e-9);
  r = await solve([L('frictionless', { scope: face('p1', 0, 2, 4) }), L('tempLoad', { T: 395.15 })]); near('free expansion', mean(box, r, 'p1:1')[0], 1.2e-4, 1e-9);
  r = await solve([...sides, L('elasticSup', { scope: A0, k: 1e12 }), L('force', { scope: A1, mag: 1000, dir: [-1, 0, 0] })]); near('elastic support', mean(box, r, 'p1:0')[0], -2.5e-6, 1e-8); near('  its reaction', r.F(1).F[0], 1000, 1e-8);
  r = await solve([...sides, L('compOnly', { scope: A0 }), L('force', { scope: A1, mag: 1000, dir: [-1, 0, 0] })]); near('compression only support', r.F(1).F[0], 1000, 1e-4);
  r = await solve([L('force', { scope: A1, mag: 100, dir: [1, 0, 0] })], [], { inertiaRelief: true }); near('inertia relief acceleration', r.stats.inertiaRelief.accel[0], 100 / (7850 * 4e-5), 1e-9);
  r = await solve([L('fixed', { scope: A0 }), L('force', { scope: A1, mag: { tab: [[0, 0], [1, 100], [2, -50]] } })], [], { steps: 2 }); near('second load step from a table', last(r).react[Object.keys(last(r).react)[0]].F[2], -50, 1e-8);
  /* springs and joints */
  const sp = (id, o) => Sc.newConnection('spring', Object.assign({ id, b: A0, ground: true, gp: [-0.05, 0.01, 0.01], k: 1e6 }, o));
  r = await solve([...sides, L('force', { scope: A1, mag: 1000, dir: [1, 0, 0] })], [sp('s')]); near('spring', mean(box, r, 'p1:0')[0], 1e-3, 1e-8); near('  its tension', last(r).react.s.N, 1000, 1e-8);
  r = await solve([...sides, L('force', { scope: A1, mag: 1000, dir: [-1, 0, 0] })], [sp('c', { works: 'compression' }), sp('t', { works: 'tension' })]); near('one-way springs: compression side', last(r).react.c.N, -1000, 1e-5); near('  tension side', last(r).react.t.N, 0, 1e-6);
  const pin = (type, o) => Sc.newConnection('joint', Object.assign({ id: 'j', b: A0, ground: true, type, axis: [0, 1, 0] }, o));
  r = await solve([L('force', { scope: A1, mag: 100 }), L('disp', { scope: { kind: 'vertex', items: [['p1', 9]] }, uz: 0 })].slice(0, 1).concat(L('elasticSup', { scope: face('p1', 4), k: 1e10 })), [pin('revolute')]); near('hinge carries no moment about its axis', last(r).react.j.M[1], 0, 1e-6); near('  hinge + foundation carry the load', last(r).react.j.F[2] + r.F(1).F[2], 100, 1e-7);
  r = await solve([L('force', { scope: A1, mag: 100 })], [pin('fixed')]); near('fixed joint moment', last(r).react.j.M[1], -10, 1e-7);
  /* thick tube, shell plate, 2D */
  { const m = ring('p1', 'hex20', [5, 5, 1], 0.05, 0.1, 0.01), doc = S.doc(['p1']); r = await run(doc, m, st([L('frictionless', { scope: face('p1', 2, 3, 4, 5) }), L('pressure', { scope: face('p1', 0), p: 1e8 })])); const n = m.facets['p1:0'].list[0].conn[0]; near('thick tube, bore movement', V.len([...last(r).u.slice(3 * n, 3 * n + 3)]), ((1e8 * 0.05) / E) * 1.3 * (0.05 ** 2 * 0.4 + 0.01) / 0.0075, 2e-3); }
  { const m = grid('p1', 'shl4', [16, 16], [1, 1]), doc = S.doc(['p1']); Object.assign(doc.parts[0], { kind: 'surface', thick: 0.01 }); r = await run(doc, m, st([L('simpleSup', { scope: edge('p1', 0, 1, 2, 3) }), L('pressure', { scope: face('p1', 0), p: 1e4 })])); near('simply supported plate', Math.max(...last(r).u.map(Math.abs)), (0.00406235 * 1e4) / (E * 1e-6 / 12 / 0.91), 0.012); }
  { const m = grid('p1', 'quad8', [5, 2], [0.05, 0.02], [0.05, 0, 0]), doc = S.doc(['p1']); Object.assign(doc.parts[0], { kind: 'surface', flat: 'axi' }); r = await run(doc, m, st([L('frictionless', { scope: edge('p1', 0, 2) }), L('pressure', { scope: edge('p1', 3), p: 1e8 })])); near('same tube, axisymmetric', last(r).u[3 * m.lines['p1:3'].conn[0]], ((1e8 * 0.05) / E) * 1.3 * (0.05 ** 2 * 0.4 + 0.01) / 0.0075, 2e-3); }
  /* nonlinear */
  { const m = S.box('p1', 'hex20', [16, 1, 1], [1, 0.02, 0.02]), doc = S.doc(['p1']); Object.assign(doc.materials[0], { nu: 0, E: 1.2e10 }); const P = 4 * 1.2e10 * 0.02 ** 4 / 12; r = await run(doc, m, st([L('fixed', { scope: A0 }), L('force', { scope: A1, mag: P })], { large: true, sub0: 4 })); const u = mean(m, r, 'p1:1'); near('elastica, sideways', -u[2], 0.66996, 0.004); near('  shortening', -u[0], 0.32894, 0.004); }
  { const m = S.box('p1', 'hex20', [10, 1, 1], [1, 0.1, 0.1]), doc = S.doc(['p1']); doc.materials[0].nu = 0; const q = Math.PI / 2; r = await run(doc, m, st([L('fixed', { scope: A0 }), L('moment', { scope: A1, behave: 'rigid', mag: (q * E * 1e-4) / 12, dir: [0, 0, 1] })], { large: true, sub0: 4 })); const u = mean(m, r, 'p1:1'); near('bent to a quarter circle, x', u[0], Math.sin(q) / q - 1, 0.01); near('  y', u[1], (1 - Math.cos(q)) / q, 0.01);
    r = await run(doc, m, st([L('remoteDisp', { scope: A0, behave: 'rigid', ux: 0, uy: 0, uz: 0, rx: 0, ry: 0, rz: 1.2 })], { large: true, sub0: 4 })); const w = mean(m, r, 'p1:1'); near('turned 69 degrees by a rigid link', Math.hypot(w[0] + 1 - Math.cos(1.2), w[1] - Math.sin(1.2)), 0, 1e-6); near('  without stress', Math.max(...last(r).sig.map(Math.abs)) / E, 0, 1e-8); }
  { const m = S.box('p1', 'hex8', [3, 1, 1], [0.1, 0.01, 0.01]), doc = S.doc(['p1']); Object.assign(doc.materials[0], { plastic: 'bilinear', Sy: 2.5e8, Et: 2e9 }); r = await run(doc, m, st([L('frictionless', { scope: face('p1', 0, 2, 4) }), L('force', { scope: A1, mag: { tab: [[0, 0], [1, 3e4], [2, 0]] }, dir: [1, 0, 0] })], { steps: 2, sub0: 2 })); near('yielded bar, loaded', mean(m, r, 'p1:1', r.sets.find((q) => q.t === 1))[0], 0.1 * (3e8 / E + 5e7 * (1 / 2e9 - 1 / E)), 1e-6); near('  after unloading', mean(m, r, 'p1:1')[0], 0.1 * 5e7 * (1 / 2e9 - 1 / E), 1e-6); }
  { const a = 0.1, b = 0.2, c = 0.15, ky = 2.5e8 / Math.sqrt(3), p = ky * (2 * Math.log(c / a) + 1 - (c / b) ** 2), m = ring('p1', 'hex20', [10, 4, 1], a, b, 0.02), doc = S.doc(['p1']); Object.assign(doc.materials[0], { plastic: 'bilinear', Sy: 2.5e8, Et: 1e6 }); r = await run(doc, m, st([L('frictionless', { scope: face('p1', 2, 3, 4, 5) }), L('pressure', { scope: face('p1', 0), p })], { sub0: 4 })); let f = 0, i = 0; for (const q of m.blocks[0].conn) if (last(r).epeq[i++] > 1e-6) f = Math.max(f, Math.hypot(m.X[3 * q], m.X[3 * q + 1])); near('yielded tube, plastic front', f, c, 0.04); const n = m.facets['p1:1'].list[0].conn[0]; near('  outside movement', V.len([...last(r).u.slice(3 * n, 3 * n + 3)]), (0.91 / E) * 2 * ky * (c / b) ** 2 * b, 0.01);
    doc.materials[0].Et = 0; r = await run(doc, m, st([L('frictionless', { scope: face('p1', 2, 3, 4, 5) }), L('pressure', { scope: face('p1', 0), p: 3 * ky * Math.log(2) })], { sub0: 8, subMax: 30 })); near('burst pressure: stops at the limit load', last(r).t * 1.5, 1, 0.03); yes('  keeps what was solved and says so', !r.ok && r.sets.length > 1 && r.warnings.some((w) => /Stopped at \d+%/.test(w)), r.warnings[0]); }
  { const m = ring('p1', 'hex20', [2, 4, 1], 0.1, 0.12, 0.01), doc = S.doc(['p1']), mu = 1e6; Object.assign(doc.materials[0], { hyper: 'neo', hc: [[mu]], d1: 2e-10 }); const la = 1.5, lb = Math.sqrt(0.12 ** 2 - 0.01 + 0.15 ** 2) / 0.12, P = mu * (Math.log(la / lb) + 0.5 * (lb ** -2 - la ** -2)); r = await run(doc, m, st([L('frictionless', { scope: face('p1', 2, 3, 4, 5) }), L('pressure', { scope: face('p1', 0), p: P })], { large: true, sub0: 5 })); const n = m.facets['p1:0'].list[0].conn[0]; near('rubber tube blown up 50% by pressure that follows', V.len([...last(r).u.slice(3 * n, 3 * n + 3)]), 0.05, 0.01); }
  /* what a person is told */
  const says = async (name, f, re) => { try { const q = await f(); const t = q.warnings.join(' '); yes(name, re.test(t), t.slice(0, 160)); } catch (e) { yes(name, e.plain && re.test(e.message), e.message.slice(0, 200)); } };
  await says('no support', () => solve([L('force', { scope: A1, mag: 1 })]), /can move freely/);
  await says('one direction left', () => solve([...sides, L('force', { scope: A1, mag: 1 })]), /“Part” can slide along X/);
  await says('no load', () => solve([L('fixed', { scope: A0 })]), /no load/);
  await says('two supports disagree', () => solve([L('fixed', { scope: A0 }), L('disp', { scope: face('p1', 2), uy: 1e-5 })]), /disagree/);
  await says('empty contact side', () => solve([L('fixed', { scope: A0 }), L('gravity', {})], [Sc.newConnection('contact', { id: 'c', a: A0 })]), /nothing picked on its second side/);
  { const run1 = (p) => run(S.doc(['p1']), box, Object.assign(st([L('fixed', { scope: A0 }), L('pressure', { scope: face('p1', 1), p })], { large: true, steps: 2, endTimes: [[1], [2]], sub0: 4 })));
    const a = await run1({ tab: [[0, 0], [2, -4e7]] }), b = await run1({ fn: '-2e7*time' }), top = (r) => Math.max(...r.sets[r.sets.length - 1].u);
    near('table pressure with large deflection equals the same formula', top(a), top(b), 1e-6); }
  await says('no material', () => { const doc = S.doc(['p1']); doc.parts[0].mat = 'gone'; return run(doc, box, st([L('fixed', { scope: A0 })])); }, /has no material/);
  console.log(bad ? `${bad} FAILED` : 'all passed'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack, e.hint || ''); process.exit(1); });
