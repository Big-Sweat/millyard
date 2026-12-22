/* Independent checks of Cribwork against published benchmarks and closed-form answers. Each case draws its part, meshes it with
   the real mesher and solves it through TR.solve, the way a person would. femAsset meshes stand in only where the shape can't
   be drawn (ellipses, hemisphere, Z-section, twisted beam). See run.js.

   case: { id, title, source, target, unit, how, tol?, run: async () => ({ value, m, applied?, note?, also? }) }
     value    what Cribwork gave, in the unit of target
     applied  total load worked out by hand; run.js compares it with the support reactions
     also     further numbers {name: [got, want]} that belong to the same case, listed under it */
const fs = require('fs'), path = require('path');
const TR = require('../load'), S = TR.schema, G0 = 9.80665, PI = Math.PI;
const cases = (module.exports = []);

/* ---------------- small helpers ---------------- */
const mat = (o) => Object.assign(S.defaults(S.material), { id: 'm', name: 'm' }, o);
const shape = (kind, name, p, over) => S.newPart(kind, { type: 'shape', shape: name, p: Object.assign(S.defaults(S.shape[name]), p) }, Object.assign({ id: 'p', mat: 'm' }, over));
const fem = (kind, bodies, over, o) => { const f = TR.femAsset('fem', bodies, o); return { assets: { fem: f.asset }, sets: f.sets, parts: bodies.map((b, i) => S.newPart(kind, { type: 'mesh', asset: 'fem', body: i }, Object.assign({ id: i ? 'p' + i : 'p', mat: 'm' }, over))) }; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mid = (P) => { let L = 0; const s = [0]; for (let i = 3; i < P.length; i += 3) s.push((L += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]))); let k = 1; while (k < s.length - 1 && s[k] < L / 2) k++; const f = (L / 2 - s[k - 1]) / (s[k] - s[k - 1] || 1); return [0, 1, 2].map((c) => P[3 * k - 3 + c] * (1 - f) + P[3 * k + c] * f); };
const L = (kind, o) => S.newLoad(kind, o);
class Model {
  constructor(o) {
    this.assets = o.assets || {}; const d = (this.doc = S.newDoc('check')); d.parts = o.parts; d.materials = o.mats || [mat({})]; d.connections = o.conns || []; d.coords = o.coords || []; Object.assign(d.mesh, o.mesh || {}); if (o.units) d.units = o.units;
    this.geom = TR.geom.build(d, this.assets);
  }
  gp(id) { return this.geom.parts.find((g) => g.id === id); }
  near(kind, id, pts, pos) { const g = this.gp(id), list = g[kind + 's'] || (kind === 'vertex' ? g.verts : g.faces); return { kind, items: pts.map((p) => { let b = null, d = Infinity; for (const q of list) { const e = dist(pos(q), p); if (e < d) { d = e; b = q; } } return [id, b.id]; }) }; }
  /* pick by where the middle of the entity is; part 'p' unless the first argument is a part id */
  F(...a) { const id = typeof a[0] === 'string' ? a.shift() : 'p'; return this.near('face', id, a, (f) => f.c); }
  E(...a) { const id = typeof a[0] === 'string' ? a.shift() : 'p'; return this.near('edge', id, a, (e) => mid(e.P)); }
  V(...a) { const id = typeof a[0] === 'string' ? a.shift() : 'p'; const s = this.near('vertex', id, a, (v) => v.p); return s; }
  B(...ids) { return { kind: 'body', items: (ids.length ? ids : ['p']).map((i) => [i, 0]) }; }
  if(kind, id, test) { const g = this.gp(id), list = kind === 'face' ? g.faces : kind === 'edge' ? g.edges : g.verts; return { kind, items: list.filter(test).map((q) => [id, q.id]) }; }
  async solve(type, loads, set, over) {
    const a = S.newAnalysis(type, Object.assign({ loads }, over)); Object.assign(a.set, set); this.doc.analyses.push(a);
    if (!this.mesh) this.mesh = await TR.mesh.build(this.doc, this.geom);
    this.results = this.results || {}; this.a = a; this.ctx = TR.testCtx({ results: this.results, assets: this.assets });
    return (this.r = await TR.solve(this.doc, this.geom, this.mesh, a.id, this.ctx));
  }
  at(field, p, o, r) { return TR.post.probe(this.doc, this.geom, this.mesh, r || this.r, Object.assign({ p, field }, o)).v; }
  field(name, o, r) { return TR.post.field(this.doc, this.geom, this.mesh, r || this.r, name, o || {}); }
  /* sum of what the supports push back with, taken straight from the result */
  held(r) { const s = (r || this.r).sets.at(-1), F = [0, 0, 0]; for (const id in s.react) { const l = this.a.loads.find((q) => q.id === id); if (l && S.load[l.kind].group === 'Supports') for (let c = 0; c < 3; c++) F[c] += s.react[id].F[c]; } return F; }
  get nn() { return this.mesh.nn; }
}
/* grid of quads or bricks pushed through a map. n divisions, f(u,v[,w]) -> point, u v w in 0..1 */
function grid(type, n, f) {
  const E = TR.ET[type], d3 = E.dim === 3, [nx, ny, nz] = [n[0], n[1], d3 ? n[2] : 0], q = E.order === 2 ? 2 : 1, key = new Map(), X = [], conn = [];
  const node = (i, j, k) => { const id = i + ',' + j + ',' + k; let a = key.get(id); if (a === undefined) { a = X.length / 3; key.set(id, a); X.push(...f(i / (q * nx), j / (q * ny), d3 ? k / (q * nz) : 0)); } return a; };
  const C = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].slice(0, E.nc);
  for (let k = 0; k < (nz || 1); k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = C.map((a) => [q * (i + a[0]), q * (j + a[1]), q * (k + a[2])]); c.forEach((a) => conn.push(node(...a)));
    if (q === 2) for (const [a, b] of E.edges) conn.push(node((c[a][0] + c[b][0]) / 2, (c[a][1] + c[b][1]) / 2, (c[a][2] + c[b][2]) / 2));
  }
  const at = (t) => { const o = []; for (const [k, a] of key) { const [i, j, l] = k.split(',').map(Number); if (t(i / (q * nx), j / (q * ny), d3 ? l / (q * nz) : 0)) o.push(a); } return o; };
  return { X, blocks: [{ type, conn }], at };
}
/* several grids that meet along borders become one body */
function weld(gs, tol = 1e-7) { const X = [], conn = [], map = new Map(); for (const g of gs) { const id = []; for (let i = 0; i < g.X.length; i += 3) { const k = [0, 1, 2].map((c) => Math.round(g.X[i + c] / tol)).join(); if (!map.has(k)) { map.set(k, X.length / 3); X.push(g.X[i], g.X[i + 1], g.X[i + 2]); } id.push(map.get(k)); } g.blocks[0].conn.forEach((i) => conn.push(id[i])); } return { X, blocks: [{ type: gs[0].blocks[0].type, conn }] }; }
const arc = (r, a0, a1, n, c = [0, 0]) => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / n; return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; });
const add = (id, title, o) => cases.push(Object.assign({ id, title }, o));
Object.assign(cases, { TR, S, Model, mat, shape, fem, grid, weld, L, dist });
const AB = 'https://docs.software.vt.edu/abaqusv2023/English/SIMACAEBMKRefMap/', NAF = 'NAFEMS, The Standard NAFEMS Benchmarks (1990), ', HOOPS = '; target cross-checked at https://docs.techsoft3d.com/hoops/mesh/_static/benchmark_reports/benchmark_results_3.1.0.pdf';

/* ---------------- NAFEMS linear elastic ---------------- */
add('LE1', 'Elliptic membrane', { source: NAF + 'LE1' + HOOPS, target: 92.7, unit: 'MPa', how: 'Quarter ring between two ellipses, plane stress quad8 12 x 16, outward pressure 10 MPa on the outer edge; stress Y at (2, 0)',
  async run() {
    const g = grid('quad8', [16, 12], (u, v) => { const t = v * PI / 2, s = u; return [(2 + 1.25 * s) * Math.cos(t), (1 + 1.75 * s) * Math.sin(t), 0]; });
    const m = new Model({ ...fem('surface', [g], { flat: 'pstress', thick: 0.1 }), mats: [mat({ E: 2.1e11 })] }), out = m.E([3.25 * Math.SQRT1_2, 2.75 * Math.SQRT1_2, 0]);
    await m.solve('static', [L('disp', { scope: m.E([2.6, 0, 0]), uy: 0 }), L('disp', { scope: m.E([0, 1.9, 0]), ux: 0 }), L('pressure', { scope: out, p: -1e7 })]);
    return { m, value: m.at('s.yy', [2, 0, 0]) / 1e6, applied: [1e7 * 0.1 * 2.75, 1e7 * 0.1 * 3.25, 0] };
  } });
add('LE3', 'Hemisphere with point loads', { source: NAF + 'LE3; https://abaqus-docs.mit.edu/2017/English/SIMACAEBMKRefMap/simabmk-c-le3.htm', target: 0.185, unit: 'm', how: 'One eighth of a sphere (R 10, t 0.04) in shell quads, 3 patches of 16 x 16, 2 kN out at A and in at C; X move of A',
  async run() {
    const n = 16, c = [1, 1, 1].map((q) => q / Math.sqrt(3)), on = (p) => { const l = Math.hypot(...p); return p.map((q) => (10 * q) / l); }, ax = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], slerp = (a, b, t) => { const w = Math.acos(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]); return a.map((q, i) => (Math.sin((1 - t) * w) * q + Math.sin(t * w) * b[i]) / Math.sin(w)); };
    const patch = (i) => { const a = ax[i], b = ax[(i + 1) % 3], d = ax[(i + 2) % 3], ab = slerp(a, b, 0.5), ad = slerp(a, d, 0.5); return grid('shl4', [n, n], (u, v) => on(slerp(slerp(a, ab, u), slerp(ad, c, u), v))); };
    const m = new Model({ ...fem('surface', [weld([0, 1, 2].map(patch))], { thick: 0.04 }), mats: [mat({ E: 6.825e10 })] });
    const y0 = m.if('edge', 'p', (e) => Math.abs(mid(e.P)[1]) < 1e-6), x0 = m.if('edge', 'p', (e) => Math.abs(mid(e.P)[0]) < 1e-6);
    await m.solve('static', [L('disp', { scope: y0, uy: 0 }), L('fixedRot', { scope: y0, ry: false }), L('disp', { scope: x0, ux: 0 }), L('fixedRot', { scope: x0, rx: false }), L('disp', { scope: m.V([0, 0, 10]), uz: 0 }), L('force', { scope: m.V([10, 0, 0]), mag: 2000, dir: [1, 0, 0] }), L('force', { scope: m.V([0, 10, 0]), mag: 2000, dir: [0, -1, 0] })]);
    return { m, value: m.at('u.x', [10, 0, 0]), applied: [2000, -2000, 0] };
  } });
add('LE5', 'Z-section cantilever in torsion', { source: NAF + 'LE5' + HOOPS + '; dimensions https://ansyshelp.ansys.com/public/Views/Secured/corp/v242/en/ans_vm/Hlp_V_vmfebstale5.html', target: -108, unit: 'MPa', how: 'Shell quads, web 2 m and flanges 1 m, 10 m long, 0.1 thick, 0.6 MN sideways on each flange end; mid-surface stress X at a flange tip, x = 2.5',
  async run() {
    const n = 32, w = 4, m = new Model({ ...fem('surface', [weld([grid('shl4', [n, 2 * w], (u, v) => [10 * u, 0, 2 * v - 1]), grid('shl4', [n, w], (u, v) => [10 * u, v, 1]), grid('shl4', [n, w], (u, v) => [10 * u, v - 1, -1])])], { thick: 0.1 }), mats: [mat({ E: 2.1e11 })] });
    await m.solve('static', [L('fixed', { scope: m.if('edge', 'p', (e) => Math.abs(mid(e.P)[0]) < 1e-6) }), L('force', { scope: m.E([10, 0.5, 1]), mag: 6e5, dir: [0, 1, 0] }), L('force', { scope: m.E([10, -0.5, -1]), mag: 6e5, dir: [0, -1, 0] })]);
    const a = m.at('s.xx', [2.5, 1, 1], { layer: 'mid' }) / 1e6, b = m.at('s.xx', [2.5, -1, -1], { layer: 'mid' }) / 1e6;
    return { m, value: -Math.abs(a), applied: [0, 0, 0], scale: 6e5, note: `tips ${a.toFixed(1)} and ${b.toFixed(1)}; torque at the wall ${(m.r.sets[0].react[m.a.loads[0].id].M[0] / 1e6).toFixed(4)} MN·m (want 1.2)` };
  } });
add('LE6', 'Skew plate under pressure', { source: NAF + 'LE6' + HOOPS, target: 0.802, unit: 'MPa', how: 'Flat profile, 1 m sides at 30°, 10 mm thick, all edges held in Z, 700 Pa; largest principal stress at the middle of the underside',
  async run() {
    const c = Math.cos(PI / 6), m = new Model({ parts: [shape('surface', 'sheetProfile', { pts: [[0, 0], [1, 0], [1 + c, 0.5], [c, 0.5]] }, { thick: 0.01 })], mats: [mat({ E: 2.1e11 })], mesh: { size: 0.025 } });
    await m.solve('static', [L('disp', { scope: { kind: 'edge', items: [0, 1, 2, 3].map((i) => ['p', i]) }, uz: 0 }), L('disp', { scope: m.V([0, 0, 0]), ux: 0, uy: 0 }), L('disp', { scope: m.V([1, 0, 0]), uy: 0 }), L('pressure', { scope: { kind: 'face', items: [['p', 0]] }, p: 700, dirBy: 'vector', dir: [0, 0, -1] })]);
    return { m, value: m.at('s.1', [(1 + c) / 2, 0.25, 0], { layer: 'bot' }) / 1e6, applied: [0, 0, -350] };
  } });
add('LE10', 'Thick elliptic plate', { source: NAF + 'LE10' + HOOPS, target: -5.38, unit: 'MPa', how: 'Quarter plate 0.6 thick, hex20 14 x 10 x 4, 1 MPa on top, outer face held in X and Y and its mid line in Z; stress Y at (2, 0, top)',
  async run() {
    const g = grid('hex20', [10, 14, 4], (u, v, w) => { const t = v * PI / 2, s = u; return [(2 + 1.25 * s) * Math.cos(t), (1 + 1.75 * s) * Math.sin(t), 0.6 * w]; }), nodeSets = [{ name: 'mid', nodes: g.at((u, v, w) => u === 1 && w === 0.5) }];
    const M = fem('solid', [{ X: g.X, blocks: g.blocks, nodeSets }]), m = new Model({ ...M, mats: [mat({ E: 2.1e11 })] }), ms = M.sets.find((s) => s.name === 'mid');
    const top = m.F([1.7, 1.2, 0.6]), out = m.if('face', 'p', (f) => f.type !== 'plane' && Math.hypot(f.c[0] / 2.6, f.c[1] / 1.9) > 0.9); // a finer mesh splits the smooth outer face in two
    await m.solve('static', [L('disp', { scope: m.F([2.62, 0, 0.3]), uy: 0 }), L('disp', { scope: m.F([0, 1.87, 0.3]), ux: 0 }), L('disp', { scope: out, ux: 0, uy: 0 }), L('disp', { scope: { kind: ms.kind, items: ms.ids.map((i) => ['p', i]) }, uz: 0 }), L('pressure', { scope: top, p: 1e6 })]);
    return { m, value: m.at('s.yy', [2, 0, 0.6]) / 1e6, applied: [0, 0, -1e6 * PI / 4 * (3.25 * 2.75 - 2)] };
  } });
/* half section of the LE11 body: r, z */
const le11 = (n) => [...arc(1, 0, PI / 4, n), [Math.SQRT1_2, 1.79], [1, 1.79], [1, 1.39], ...arc(1.4, PI / 6, 0, n)];
const hot11 = { fn: '295.15+sqrt(x^2+y^2)+z' };
const LE11SRC = NAF + 'LE11' + HOOPS + '; outline https://featool.com/doc/Structural_Mechanics_07_temperature_loading1';
add('LE11', 'Cylinder, taper and sphere heated unevenly', { source: LE11SRC, target: -105, unit: 'MPa', how: 'Revolved profile, 90°, arcs as 10 short lines, temperature by formula r + z, ends held in Z; stress Z at (1, 0, 0)',
  async run() {
    const m = new Model({ parts: [shape('solid', 'revolve', { pts: le11(10), deg: PI / 2 })], mats: [mat({ E: 2.1e11, alpha: 2.3e-4 })], mesh: { size: 0.12 } }), is = (c, v) => m.if('face', 'p', (f) => f.type === 'plane' && f.n && Math.abs(Math.abs(f.n[c]) - 1) < 1e-6 && Math.abs(f.c[c] - v) < 1e-6);
    await m.solve('static', [L('frictionless', { scope: is(1, 0) }), L('frictionless', { scope: is(0, 0) }), L('frictionless', { scope: is(2, 0) }), L('frictionless', { scope: is(2, 1.79) }), L('tempLoad', { T: hot11 })]);
    return { m, value: m.at('s.zz', [1, 0, 0]) / 1e6, applied: [0, 0, 0], scale: 1e8 };
  } });
add('LE11a', 'LE11 again as an axisymmetric sheet', { source: LE11SRC, target: -105, unit: 'MPa', how: 'Same outline as a flat axisymmetric profile about Y; stress Y at (1, 0)',
  async run() {
    const m = new Model({ parts: [shape('surface', 'sheetProfile', { pts: le11(10) }, { flat: 'axi' })], mats: [mat({ E: 2.1e11, alpha: 2.3e-4 })], mesh: { size: 0.06 } });
    await m.solve('static', [L('disp', { scope: m.E([1.2, 0, 0]), uy: 0 }), L('disp', { scope: m.E([0.85, 1.79, 0]), uy: 0 }), L('tempLoad', { T: { fn: '295.15+x+y' } })]);
    return { m, value: m.at('s.yy', [1, 0, 0]) / 1e6, applied: [0, 0, 0], scale: 1e8 };
  } });

/* ---------------- NAFEMS thermal ---------------- */
add('T1', 'Membrane with a hot spot', { source: NAF + 'T1; ' + AB + 'simabmk-c-t1.htm (E α ΔT / 2 for a round spot in a wide sheet)', target: 50, unit: 'MPa', how: 'Quarter of a 20 x 20 sheet, plane stress, hot disc of radius 1 bonded into it as a second body; stress Y just outside the spot',
  async run() {
    const R = 1, H = 10, a = arc(R, 0, PI / 2, 24), m = new Model({ parts: [shape('surface', 'sheetProfile', { pts: [[R, 0], [H, 0], [H, H], [0, H], ...a.slice(1).reverse()] }, { flat: 'pstress', thick: 1 }), shape('surface', 'sheetProfile', { pts: [[0, 0], ...a] }, { id: 'h', flat: 'pstress', thick: 1 })], mats: [mat({ E: 1e11, alpha: 1e-5 })], mesh: { size: 0.8, locals: [] } });
    m.doc.mesh.locals = [S.newMeshLocal('size', { scope: m.B('h'), size: 0.12 }), S.newMeshLocal('size', { scope: m.if('edge', 'p', (e) => mid(e.P)[0] < 1.01 && mid(e.P)[1] < 1.01), size: 0.07 })];
    m.doc.connections = [S.newConnection('contact', { a: m.if('edge', 'h', (e) => Math.hypot(...mid(e.P)) > 0.99), b: m.if('edge', 'p', (e) => Math.hypot(...mid(e.P)) < 1.001) })];
    await m.solve('static', [L('disp', { scope: m.E([5.5, 0, 0]), uy: 0 }), L('disp', { scope: m.E('h', [0.5, 0, 0]), uy: 0 }), L('disp', { scope: m.E([0, 5.5, 0]), ux: 0 }), L('disp', { scope: m.E('h', [0, 0.5, 0]), ux: 0 }), L('tempLoad', { scope: m.B('h'), T: 395.15 })]);
    const v = m.at('s.yy', [1.001, 0, 0]) / 1e6; return { m, value: v, applied: [0, 0, 0], scale: 5e7, note: 'inside the spot ' + (m.at('s.yy', [0.3, 0.3, 0]) / 1e6).toFixed(1) + ' (want -50)' };
  } });
add('T2', 'Bar losing heat by radiation', { source: NAF + 'T2; ' + AB + 'simabmk-c-t2.htm; same as solving k(1000-T)/L = εσ(T⁴-300⁴)', target: 927.0, unit: 'K', how: 'Block 0.1 long, 1000 K at one end, emissivity 0.98 to 300 K at the other',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 0.1, y: 0.01, z: 0.01 })], mats: [mat({ k: 55.6 })], mesh: { size: 0.01 } }), a = m.gp('p').bbox, y = (a[1] + a[4]) / 2, z = (a[2] + a[5]) / 2;
    await m.solve('thermal', [L('temp', { scope: m.F([a[0], y, z]), T: 1000 }), L('radiation', { scope: m.F([a[3], y, z]), eps: 0.98, T: 300 })]);
    const T = m.at('T', [a[3], y, z]), Q = m.r.sets.at(-1).react; return { m, value: T, note: 'heat in and out ' + Object.values(Q).map((q) => q.Q.toFixed(3)).join(' ') + ' W' };
  } });
add('T3', 'Bar with one end heated in a sine wave', { source: NAF + 'T3; confirmed by a separate finite-difference run, 36.606', target: 36.6, unit: '°C', how: 'Block 0.1 long starting at 0 °C, one end 0 °C, the other 100 sin(πt/40) °C; 0.02 from the hot end at 32 s',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 0.1, y: 0.01, z: 0.01 })], mats: [mat({ k: 35, cp: 440.5, rho: 7200 })], mesh: { size: 0.005 } }), a = m.gp('p').bbox, y = (a[1] + a[4]) / 2, z = (a[2] + a[5]) / 2;
    await m.solve('thermalT', [L('temp', { scope: m.F([a[0], y, z]), T: 273.15 }), L('temp', { scope: m.F([a[3], y, z]), T: { fn: '273.15+100*sin(pi*time/40)' } })], { t0: 273.15, tEnd: 32, dt: 0.25, dtMax: 1 });
    return { m, value: m.at('T', [a[3] - 0.02, y, z]) - 273.15, note: m.r.sets.length + ' times kept' };
  } });
add('T4', 'Plate cooled by convection', { source: NAF + 'T4; ' + AB + 'simabmk-c-t4.htm', target: 18.3, unit: '°C', how: 'Block 0.6 x 1.0, bottom at 100 °C, left insulated, right and top losing heat to 0 °C at 750 W/m²K; right edge 0.2 up',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 0.6, y: 1, z: 0.05 })], mats: [mat({ k: 52 })], mesh: { size: 0.05 } }), b = m.gp('p').bbox, c = [0, 1, 2].map((i) => (b[i] + b[i + 3]) / 2);
    await m.solve('thermal', [L('temp', { scope: m.F([c[0], b[1], c[2]]), T: 373.15 }), L('convection', { scope: m.F([b[3], c[1], c[2]], [c[0], b[4], c[2]]), h: 750, T: 273.15 })]);
    return { m, value: m.at('T', [b[3], b[1] + 0.2, c[2]]) - 273.15 };
  } });

/* ---------------- NAFEMS free vibration ---------------- */
const hz = (m) => m.r.modes.f, worst = (f, want) => want.reduce((b, w, i) => (Math.abs(f[i] / w - 1) > Math.abs(b[0] / b[1] - 1) ? [f[i], w] : b), [f[0], want[0]]);
add('FV32', 'Tapered membrane, clamped', { source: NAF + 'FV32; https://abaqus-docs.mit.edu/2017/English/SIMACAEBMKRefMap/simabmk-c-fv32.htm', target: 44.623, unit: 'Hz', how: 'Flat profile 10 long, 5 to 1 wide, plane stress; first six modes',
  async run() {
    const m = new Model({ parts: [shape('surface', 'sheetProfile', { pts: [[0, -2.5], [10, -0.5], [10, 0.5], [0, 2.5]] }, { flat: 'pstress', thick: 0.05 })], mats: [mat({ rho: 8000 })], mesh: { size: 0.5 } });
    await m.solve('modal', [L('fixed', { scope: m.E([0, 0, 0]) })], { nModes: 6 }); const w = [44.623, 130.03, 162.7, 246.05, 379.9, 391.44], f = hz(m);
    return { m, value: f[0], also: { 'worst of six': worst(f, w) } };
  } });
add('FV52', 'Simply supported thick square plate', { source: NAF + 'FV52; https://help.altair.com/hwsolvers/os/topics/solvers/os/simply_supported_soid_square_plate_fv52_r.htm', target: 45.897, unit: 'Hz', tol: 5, how: 'Block 10 x 10 x 1, the four bottom edges held in Z, three free motions in plane',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 10, y: 10, z: 1 })], mats: [mat({ rho: 8000 })], mesh: { size: 1 } }), b = m.gp('p').bbox;
    await m.solve('modal', [L('disp', { scope: m.if('edge', 'p', (e) => mid(e.P)[2] < b[2] + 1e-6), uz: 0 })], { nModes: 10 }); const f = hz(m), side = (c) => m.if('face', 'p', (q) => Math.abs(q.n[c]) > 0.9);
    await m.solve('modal', [L('disp', { scope: side(0), uy: 0, uz: 0 }), L('disp', { scope: side(1), ux: 0, uz: 0 })], { nModes: 3 }); const hard = hz(m)[0], w = [45.897, 109.44, 109.44, 167.89, 193.59, 206.19, 206.19];
    return { m, value: f[3], also: { 'worst of the next six': worst(Array.from(f).slice(4), w.slice(1)), 'mode 4 with whole side faces held (3D exact)': [hard, 0.0931 / (2 * PI) * Math.sqrt(2e11 / 2.6 / 8000)] }, note: 'The published value is thick-plate theory, where the whole edge is held. Held only along the bottom line a real solid is softer, and finer meshes go on falling (43.0 Hz with 13k nodes); the 20-node run on the page cited is 2.4% low. Holding the side faces the way the theory assumes brings it back' };
  } });
add('FV12', 'Thin square plate, free', { source: NAF + 'FV12' + HOOPS, target: 1.622, unit: 'Hz', how: 'Sheet 10 x 10, 0.05 thick, no supports; modes 7 to 12',
  async run() {
    const m = new Model({ parts: [shape('surface', 'sheet', { x: 10, y: 10 }, { thick: 0.05 })], mats: [mat({ rho: 8000 })], mesh: { size: 0.5 } });
    await m.solve('modal', [], { nModes: 12 }); const f = Array.from(hz(m)), w = [1.622, 2.36, 2.922, 4.233, 4.233, 7.416];
    return { m, value: f[6], also: { 'worst of six': worst(f.slice(6), w) }, note: 'largest rigid-body frequency ' + Math.max(...f.slice(0, 6)).toExponential(1) };
  } });
add('FV5', 'Deep simply supported beam', { source: NAF + 'FV5' + HOOPS, target: 42.649, unit: 'Hz', how: 'Beam line 10 m, 2 x 2 section, one end pinned and held in twist, the other held sideways',
  async run() {
    const m = new Model({ parts: [shape('line', 'beamLine', { a: [0, 0, 0], b: [10, 0, 0] }, { sec: 'rect', dims: [[2], [2]] })], mats: [mat({ rho: 8000 })], mesh: { size: 0.5 } });
    await m.solve('modal', [L('disp', { scope: m.V([0, 0, 0]), ux: 0, uy: 0, uz: 0 }), L('fixedRot', { scope: m.V([0, 0, 0]), ry: false, rz: false }), L('disp', { scope: m.V([10, 0, 0]), uy: 0, uz: 0 })], { nModes: 9 }); const f = hz(m), w = [42.649, 42.649, 77.542, 125, 148.31, 148.31, 233.1, 284.55, 284.55];
    return { m, value: f[0], also: { 'worst of the seven bending and axial': worst([0, 1, 3, 4, 5, 7, 8].map((i) => f[i]), [0, 1, 3, 4, 5, 7, 8].map((i) => w[i])), 'twist, square bar J = 0.1406 a⁴': [f[2], (1 / 40) * Math.sqrt(2e11 / 2.6 / 8000 * 0.1406 * 6)] }, note: `twist: NAFEMS lists 77.54, which takes J equal to the polar moment. A real square bar twists at 71.2, and Cribwork gives ${f[2].toFixed(2)}` };
  } });

/* ---------------- classical, linear ---------------- */
const MH = 'MacNeal and Harder, A proposed standard set of problems to test finite element accuracy, Finite Elements in Analysis and Design 1 (1985)';
add('TWIST', 'Twisted beam, unit load at the tip', { source: MH, target: 0.005424, unit: '-', how: '12 long, 1.1 x 0.32, twisted 90°, hex20 24 x 4 x 2, load in the plane of the tip',
  async run() {
    const g = grid('hex20', [24, 4, 2], (u, v, w) => { const t = u * PI / 2, y = 1.1 * (v - 0.5), z = 0.32 * (w - 0.5); return [12 * u, y * Math.cos(t) - z * Math.sin(t), y * Math.sin(t) + z * Math.cos(t)]; });
    const m = new Model({ ...fem('solid', [g]), mats: [mat({ E: 29e6, nu: 0.22 })] }), a = m.F([0, 0, 0]), b = m.F([12, 0, 0]);
    await m.solve('static', [L('fixed', { scope: a }), L('force', { scope: b, mag: 1, dir: [0, 0, 1] })]); const uz = m.at('u.z', [12, 0, 0]), F = m.held();
    await m.solve('static', [L('fixed', { scope: a }), L('force', { scope: b, mag: 1, dir: [0, 1, 0] })]);
    return { m, value: uz, also: { 'load across the tip': [m.at('u.y', [12, 0, 0]), 0.001754] }, applied: [0, 1, 0], note: 'first load, reaction ' + F[2].toFixed(6) };
  } });
add('CURVED', 'Curved beam, unit load at the tip', { source: MH, target: 0.08734, unit: '-', how: 'Revolved rectangle, radii 4.12 to 4.32, 0.1 thick, 90°, real mesher, in-plane tip load',
  async run() {
    const m = new Model({ parts: [shape('solid', 'revolve', { pts: [[4.12, 0], [4.32, 0], [4.32, 0.1], [4.12, 0.1]], deg: PI / 2 })], mats: [mat({ E: 1e7, nu: 0.25 })], mesh: { size: 0.05 } }), a = m.F([4.22, 0, 0.05]), b = m.F([0, 4.22, 0.05]);
    await m.solve('static', [L('fixed', { scope: a }), L('force', { scope: b, mag: 1, dir: [0, 1, 0] })]); const v = m.at('u.y', [0, 4.22, 0.05]);
    await m.solve('static', [L('fixed', { scope: a }), L('force', { scope: b, mag: 1, dir: [0, 0, 1] })]); return { m, value: v, also: { 'out of plane': [m.at('u.z', [0, 4.22, 0.05]), 0.5022] }, applied: [0, 0, 1], note: 'curved-beam theory gives 0.0885 and 0.5003; with 0.1 elements (one through the thickness) out of plane comes 2.5% low' };
  } });
add('ROOF', 'Scordelis-Lo roof', { source: MH + ' (converged shell value 0.3024)', target: -0.3024, unit: '-', how: 'Thin cylinder R 25, L 50, 80° sweep, t 0.25, 90 per area downward, ends on stiff diaphragms; middle of the free edge',
  async run() {
    const A = 80 * PI / 180, m = new Model({ parts: [shape('surface', 'shellCyl', { r: 25, h: 50, deg: A }, { thick: 0.25, place: { t: [0, 0, 0], r: [0, 0, PI / 2 - A / 2] } })], mats: [mat({ E: 4.32e8, nu: 0 })], mesh: { size: 1.5 } }), R = 25, s = Math.sin(A / 2), c = Math.cos(A / 2), z0 = m.gp('p').bbox[2];
    const ends = m.if('edge', 'p', (e) => e.type === 'circle' || Math.abs(mid(e.P)[2] - z0 - 25) > 24);
    await m.solve('static', [L('disp', { scope: ends, ux: 0, uy: 0 }), L('disp', { scope: m.V([R * s, R * c, z0]), uz: 0 }), L('pressure', { scope: { kind: 'face', items: [['p', 0]] }, p: 90, dirBy: 'vector', dir: [0, -1, 0] })]);
    return { m, value: m.at('u.y', [R * s, R * c, z0 + 25]), applied: [0, -90 * 50 * 25 * A, 0] };
  } });
add('PINCH', 'Pinched cylinder with end diaphragms', { source: MH + '; Belytschko et al. obstacle course (1985)', target: 1.8248e-5, unit: '-', how: 'One eighth: thin cylinder quarter R 300, half length 300, t 3, P = 1/4 at the corner',
  async run() {
    const m = new Model({ parts: [shape('surface', 'shellCyl', { r: 300, h: 300, deg: PI / 2 }, { thick: 3 })], mats: [mat({ E: 3e6 })], mesh: { size: 7.5 } }), z0 = m.gp('p').bbox[2], c = 300 * Math.SQRT1_2, top = m.E([c, c, z0 + 300]), x = m.E([300, 0, z0 + 150]), y = m.E([0, 300, z0 + 150]), dia = m.E([c, c, z0]);
    await m.solve('static', [L('disp', { scope: dia, ux: 0, uy: 0 }), L('disp', { scope: top, uz: 0 }), L('fixedRot', { scope: top, rz: false }), L('disp', { scope: x, uy: 0 }), L('fixedRot', { scope: x, ry: false }), L('disp', { scope: y, ux: 0 }), L('fixedRot', { scope: y, rx: false }), L('force', { scope: m.V([300, 0, z0 + 300]), mag: 0.25, dir: [-1, 0, 0] })]);
    return { m, value: -m.at('u.x', [300, 0, z0 + 300]), applied: [-0.25, 0, 0] };
  } });
const KtHole = (q) => 0.284 + 2 / (1 - q) - 0.6 * (1 - q) + 1.32 * (1 - q) ** 2; // on the gross stress
add('HOLE', 'Hole in a strip of finite width', { source: "Peterson's Stress Concentration Factors, chart 4.1, Kt on gross stress for d/W = 0.2", target: KtHole(0.2) * 100, unit: 'MPa', how: 'Sheet 200 x 100 with a 20 mm hole, plane stress, 100 MPa pull on one end; stress X at the hole',
  async run() {
    const m = new Model({ parts: [shape('surface', 'sheet', { x: 0.2, y: 0.1, r: 0.01 }, { flat: 'pstress', thick: 0.002 })], mesh: { size: 0.004 } }), b = m.gp('p').bbox, cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2; m.doc.mesh.locals = [S.newMeshLocal('size', { scope: m.if('edge', 'p', (e) => e.type === 'circle'), size: 0.001 })];
    await m.solve('static', [L('disp', { scope: m.E([b[0], cy, 0]), ux: 0 }), L('disp', { scope: m.V([b[0], b[1], 0]), uy: 0 }), L('force', { scope: m.E([b[3], cy, 0]), mag: 1e8 * 0.1 * 0.002, dir: [1, 0, 0] })]);
    return { m, value: m.at('s.xx', [cx, cy + 0.01, 0]) / 1e6, applied: [2e4, 0, 0], also: { 'default mesh, no refinement': [await (async () => { const q = new Model({ parts: [shape('surface', 'sheet', { x: 0.2, y: 0.1, r: 0.01 }, { flat: 'pstress', thick: 0.002 })] }); await q.solve('static', [L('disp', { scope: q.E([b[0], cy, 0]), ux: 0 }), L('disp', { scope: q.V([b[0], b[1], 0]), uy: 0 }), L('force', { scope: q.E([b[3], cy, 0]), mag: 2e4, dir: [1, 0, 0] })]); return q.field('s.xx').max / 1e6; })(), KtHole(0.2) * 100] } };
  } });
add('LAME', 'Thick cylinder under internal pressure', { source: 'Lamé, hoop stress p(b²+a²)/(b²-a²)', target: 100 * 5 / 3, unit: 'MPa', how: 'Full tube 100/200 mm, 100 MPa in the bore, bottom face frictionless, weak springs for the rest; hoop stress in cylindrical axes',
  async run() {
    const m = new Model({ parts: [shape('solid', 'tube', { ro: 0.2, ri: 0.1, h: 0.05 })], mesh: { size: 0.0125 }, coords: [Object.assign(S.defaults(S.coord), { id: 'c', type: 'cyl' })] }), b = m.gp('p').bbox, c = m.gp('p').faces, bore = c.find((f) => f.type === 'cylinder' && Math.abs(f.r - 0.1) < 1e-9);
    await m.solve('static', [L('frictionless', { scope: { kind: 'face', items: [['p', c.find((f) => f.type === 'plane' && f.c[2] < b[2] + 1e-9).id]] } }), L('pressure', { scope: { kind: 'face', items: [['p', bore.id]] }, p: 1e8 })], { weak: 'on' });
    const p = [0.1 * Math.cos(0.7), 0.1 * Math.sin(0.7), b[2] + 0.025]; return { m, value: m.at('s.yy', p, { cs: 'c' }) / 1e6, applied: [0, 0, 0], scale: 1e8 * 0.2 * 0.05, also: { 'radial stress at the bore': [m.at('s.xx', p, { cs: 'c' }) / 1e6, -100], 'bore growth, µm': [m.at('u.x', p, { cs: 'c' }) * 1e6, 1e6 * 1e8 * 0.1 / 2e11 * (5 / 3 + 0.3)] } };
  } });
add('DISK', 'Spinning disk with a bore', { source: 'Timoshenko, Theory of Elasticity: bore hoop stress (3+ν)/4 ρω²(b² + (1-ν)/(3+ν)a²)', target: 7850 * 1000 ** 2 * 3.3 / 4 * (0.15 ** 2 + 0.7 / 3.3 * 0.025 ** 2) / 1e6, unit: 'MPa', how: 'Rotor disk 150/25 mm, 5 mm thick, 1000 rad/s, bore on a cylindrical support free to grow',
  async run() {
    const m = new Model({ parts: [shape('solid', 'disk', { ro: 0.15, ri: 0.025, t: 0.005 })], mesh: { size: 0.007 }, coords: [Object.assign(S.defaults(S.coord), { id: 'c', type: 'cyl' })] }), f = m.gp('p').faces, b = m.gp('p').bbox;
    await m.solve('static', [L('cylSup', { scope: { kind: 'face', items: [['p', f.find((q) => q.type === 'cylinder' && q.r < 0.03).id]] }, radial: 'free', axial: 'free', tangential: 'fixed' }), L('frictionless', { scope: { kind: 'face', items: [['p', f.find((q) => q.type === 'plane' && q.c[2] < b[2] + 1e-9).id]] } }), L('rotvel', { w: 1000 })]);
    return { m, value: m.at('s.yy', [0.025, 0, b[2] + 0.0025], { cs: 'c' }) / 1e6, applied: [0, 0, 0], scale: 7850 * 1e6 * 0.15 ** 3 * 0.005 };
  } });
add('PORTAL', 'Fixed portal frame pushed sideways', { source: 'Kleinlogel rigid-frame formulas, base moment Ph/2 (3k+1)/(6k+1), k = h/L', target: 1000 * 3 / 2 * 3.25 / 5.5, unit: 'N·m', how: 'Default frame 3 x 4 m, 60 mm square bar, 1000 N along the beam at the top corner',
  async run() {
    const m = new Model({ parts: [shape('line', 'frame', {}, { sec: 'rect', dims: [[0.06], [0.06]] })], mesh: { size: 0.25 } }), a = L('fixed', { scope: m.V([0, 0, 0]) }), b = L('fixed', { scope: m.V([4, 0, 0]) });
    await m.solve('static', [a, b, L('force', { scope: m.V([0, 0, 3]), mag: 1000, dir: [1, 0, 0] })]); const q = m.r.sets[0].react, up = 3 * 1000 * 3 * 0.75 / (4 * 5.5) , f = m.field('b.momentY');
    return { m, value: Math.abs(q[a.id].M[1]), applied: [1000, 0, 0], also: { 'other foot': [Math.abs(q[b.id].M[1]), 1500 * 3.25 / 5.5], 'uplift, N': [Math.abs(q[a.id].F[2]), up], 'largest moment in the diagram': [Math.max(Math.abs(f.max), Math.abs(f.min)), 1500 * 3.25 / 5.5] } };
  } });
add('EULER', 'Column buckling', { source: 'Euler, π²EI/(4L²) for a free-standing column', target: PI ** 2 * 2e11 * (0.02 * 0.01 ** 3 / 12) / (4 * 0.5 ** 2), unit: 'N', how: 'Block 0.5 long, 20 x 10 mm, one end fixed, 1 N pushing on the other',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 0.5, y: 0.02, z: 0.01 })], mesh: { size: 0.008 } }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2;
    await m.solve('static', [L('fixed', { scope: m.F([b[0], y, z]) }), L('force', { scope: m.F([b[3], y, z]), mag: 1, dir: [-1, 0, 0] })]); const from = m.a.id, F = m.held();
    const r = await m.solve('buckling', [], { nModes: 3 }, { from }); return { m, value: r.sets[0].factor, also: { 'second mode (stiff way)': [r.sets.find((s) => s.factor > 1.5 * r.sets[0].factor).factor, 4 * PI ** 2 * 2e11 * (0.02 * 0.01 ** 3 / 12) / (4 * 0.5 ** 2)] }, note: 'static reaction ' + F[0].toFixed(6) + ' N; modes ' + r.sets.map((s) => s.factor.toFixed(1)).join(' ') };
  } });
add('HOTBAR', 'Heated bar between two walls', { source: 'σ = -EαΔT', target: -240, unit: 'MPa', how: 'Block, 100 °C warmer, both ends frictionless',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', {})] }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2;
    await m.solve('static', [L('frictionless', { scope: m.F([b[0], y, z], [b[3], y, z], [(b[0] + b[3]) / 2, b[1], z], [(b[0] + b[3]) / 2, y, b[2]]) }), L('tempLoad', { T: 395.15 })]);
    return { m, value: m.at('s.xx', [(b[0] + b[3]) / 2, y, z]) / 1e6, applied: [0, 0, 0], scale: 2.4e8 * 2e-4 };
  } });

/* ---------------- dynamics ---------------- */
add('HARMON', 'Cantilever shaken at its first resonance', { source: 'Modal solution of a uniform cantilever: peak = 2F / (ζ m ω₁²), ω₁² = 12.362 EI / (m L³)', target: 1e3 * 2 * 10 * 0.2 ** 3 / (0.02 * 12.3624 * 2e11 * (0.02 * 0.01 ** 3 / 12)), unit: 'mm', how: 'Block 200 x 20 x 10, 10 N at the tip, 2% damping, 41 frequencies clustered around the modes; largest tip motion',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', { x: 0.2, y: 0.02, z: 0.01 })], mats: [mat({ nu: 0 })], mesh: { size: 0.005 } }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2, f1 = Math.sqrt(12.3624 * 2e11 * (0.02 * 0.01 ** 3 / 12) / (7850 * 0.02 * 0.01 * 0.2 ** 4)) / (2 * PI), tip = m.F([b[3], y, z]);
    const loads = () => [L('fixed', { scope: m.F([b[0], y, z]) }), L('force', { scope: tip, mag: 10, dir: [0, 0, 1] })], peak = (r) => Math.max(...TR.post.freqResponse(m.doc, m.geom, m.mesh, r, { scope: tip, field: 'u', comp: 'z', stat: 'avg' }).amp);
    const r = await m.solve('harmonic', loads(), { f0: 0.5 * f1, f1: 1.5 * f1, nf: 41, spacing: 'cluster', nModes: 6 }), v = peak(r), F = r.sets.reduce((a, s) => (Math.abs(s.freq - f1) < Math.abs(a.freq - f1) ? s : a));
    const q = await m.solve('harmonic', loads(), { f0: F.freq, f1: F.freq, nf: 1, method: 'full' }); return { m, value: 1e3 * v, also: { 'full method at the same frequency': [peak(q) * 1e3, 1e3 * Math.hypot(...[0, 1].map((k) => TR.post.freqResponse(m.doc, m.geom, m.mesh, r, { scope: tip, field: 'u', comp: 'z' })[k ? 'im' : 're'][r.sets.indexOf(F)]))] }, note: 'first mode by theory ' + f1.toFixed(1) + ' Hz' };
  } });
/* a stiff light bar with a mass on the end: one degree of freedom that can be worked out by hand */
const EIb = 2e11 * 0.01 ** 4 / 12, kb = 3 * EIb / 0.5 ** 3, wb = Math.sqrt(kb / 2);
const sdof = () => { const m = new Model({ parts: [shape('line', 'beamLine', { a: [0, 0, 0], b: [0.5, 0, 0] }, { sec: 'rect', dims: [[0.01], [0.01]] })], mats: [mat({ rho: 0.01 })], mesh: { size: 0.05 } }); m.doc.connections = [S.newConnection('pointMass', { a: m.V([0.5, 0, 0]), m: 2 })]; m.fix = () => L('fixed', { scope: m.V([0, 0, 0]) }); m.tip = m.V([0.5, 0, 0]); return m; };
add('MILES', 'Random vibration of a mass on a bar', { source: "Miles' equation, √(π/2 · f Q W), over ω² for the motion", target: Math.sqrt(PI / 2 * (wb / 2 / PI) * 10 * 0.01) * G0 / wb ** 2 * 1e3, unit: 'mm', how: '2 kg on a 0.5 m bar, flat 0.01 g²/Hz from 0.1 to 2000 Hz, 5% damping; 1-sigma motion of the mass',
  async run() {
    const m = sdof(); await m.solve('random', [m.fix(), L('psdIn', { dir: [0, 0, 1], tab: [[0.1, 0.01], [2000, 0.01]] })], { nModes: 4, zeta: 0.05 });
    const f = Math.sqrt(PI / 2 * (wb / 2 / PI) * 10 * 0.01), a = TR.post.freqResponse(m.doc, m.geom, m.mesh, m.r, { scope: m.tip, field: 'a', comp: 'z' });
    return { m, value: m.at('u.z', [0.5, 0, 0], { set: 0 }) * 1e3, also: { 'acceleration of the mass, g rms': [m.at('a.sum', [0.5, 0, 0], { set: 0 }) / G0, f], 'same from the response curve': [a.rms / G0, f] }, note: 'mode at ' + hz(m)[0].toFixed(3) + ' Hz, by hand ' + (wb / 2 / PI).toFixed(3) };
  } });
add('SPECT', 'Response spectrum on a square post', { source: 'One degree of freedom: u = Sa/ω²', target: 1e3 * 20 / wb ** 2, unit: 'mm', how: 'Same mass, flat 20 m/s² spectrum in Z, default settings (SRSS). The bar is as stiff in Y as in Z, so two modes share one frequency',
  async run() {
    const go = async (combine, w) => { const m = sdof(); if (w) m.doc.parts[0].dims = [[0.012], [0.01]]; await m.solve('spectrum', [m.fix(), L('spectrumIn', { dir: [0, 0, 1], tab: [[0.1, 20], [1000, 20]] })], { nModes: 4, combine }); return [Math.abs(m.at('u.z', [0.5, 0, 0])) * 1e3, m]; };
    const a = await go('srss'), b = await go('cqc'), c = await go('srss', true); return { m: a[1], value: a[0], also: { 'combined by CQC': [b[0], 1e3 * 20 / wb ** 2], 'SRSS with a 12 x 10 bar, no twin modes': [c[0], 1e3 * 20 / wb ** 2 / 1.2] } };
  } });
add('STEP', 'Load put on suddenly', { source: 'One degree of freedom, undamped: peak = twice the static value, at half a period', target: 2e3 * 10 / kb, unit: 'mm', how: 'Same mass on a bar, 10 N from t = 0, 100 steps a period, no numerical damping',
  async run() {
    const m = sdof(), T = 2 * PI / wb, go = async (method) => { const r = await m.solve('transient', [m.fix(), L('force', { scope: m.tip, mag: 10, dir: [0, 0, 1] })], { tEnd: T, dt: T / 100, numDamp: 0, method, nModes: 4 }), h = TR.post.history(m.doc, m.geom, m.mesh, r, { scope: m.tip, field: 'u.z' }), k = h.y.indexOf(Math.max(...h.y)); return [h.y[k] * 1e3, h.x[k] / T]; };
    const s = await go('msup'), f = await go('full'); return { m, value: f[0], also: { 'time of the peak, periods': [f[1], 0.5], 'mode superposition': [s[0], 2e3 * 10 / kb] } };
  } });

/* ---------------- nonlinear ---------------- */
const Kp = 2.5e8 * 2 / Math.sqrt(3), pP = Kp * (Math.log(1.5) + (1 - 0.5625) / 2);
add('YIELD', 'Thick cylinder yielding half way through', { source: 'Hill, The Mathematical Theory of Plasticity: plane strain, K = 2σy/√3, p = K[ln(c/a) + (1 - c²/b²)/2], outer growth (1-ν²)K c²/(E b)', target: 1e6 * (1 - 0.49 ** 2) * Kp * 0.15 ** 2 / (2e11 * 0.2), unit: 'µm', how: 'Quarter ring 100/200 mm between frictionless faces, yield 250 MPa, no hardening, 180.2 MPa inside, yielded to r = 150',
  async run() {
    const m = new Model({ parts: [shape('solid', 'revolve', { pts: [[0.1, 0], [0.2, 0], [0.2, 0.01], [0.1, 0.01]], deg: PI / 2 })], mats: [mat({ nu: 0.49, plastic: 'bilinear', Et: 1e6 })], mesh: { size: 0.01 } }), fl = m.if('face', 'p', (f) => f.type === 'plane'), bore = m.if('face', 'p', (f) => f.type === 'cylinder' && f.r < 0.11);
    const r = await m.solve('static', [L('frictionless', { scope: fl }), L('pressure', { scope: bore, p: pP })], { sub0: 5, subMin: 5 }), pe = (q) => m.at('ep.eq', [q, 0, 0.005]);
    let c = 0.1; while (c < 0.2 && pe(c) > 2e-6) c += 0.001; return { m, value: 1e6 * m.at('u.x', [0.2, 0, 0.005]), also: { 'edge of the yielded ring, mm': [c * 1e3, 150], 'hoop stress outside, MPa': [m.at('s.yy', [0.2, 0, 0.005]) / 1e6, Kp * 0.5625 / 1e6] }, applied: [0.1 * 0.01 * pP, 0.1 * 0.01 * pP, 0], note: r.sets.length + ' substeps' };
  } });
add('BAR', 'Bar pulled past yield and let go', { source: 'Bilinear curve by hand: strain 250/E + 50/Et, then unloading along E', target: 1e3 * 0.1 * (2.5e8 / 2e11 + 5e7 / 1e10), unit: 'mm', how: 'Block 100 x 20 x 10, 300 MPa, yield 250 MPa, tangent 10 GPa, second step back to zero',
  async run() {
    const m = new Model({ parts: [shape('solid', 'box', {})], mats: [mat({ plastic: 'bilinear', Et: 1e10 })], mesh: { size: 0.01 } }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2, x = (b[0] + b[3]) / 2;
    const r = await m.solve('static', [L('frictionless', { scope: m.F([b[0], y, z], [x, b[1], z], [x, y, b[2]]) }), L('force', { scope: m.F([b[3], y, z]), mag: { tab: [[0, 0], [1, 6e4], [2, 0]] }, dir: [1, 0, 0] })], { steps: 2, sub0: 4, subMin: 4 }), i = r.sets.findIndex((s) => Math.abs(s.t - 1) < 1e-9);
    return { m, value: 1e3 * m.at('u.x', [b[3], y, z], { set: i }), also: { 'left over after unloading, mm': [1e3 * m.at('u.x', [b[3], y, z]), 100 * (5e7 / 1e10 - 5e7 / 2e11)] }, applied: [0, 0, 0], scale: 6e4 };
  } });
/* tip of an inextensible cantilever under a dead load P L²/EI = q, by shooting: [down, inward] over L */
const elastica = (q) => { const go = (k0) => { let th = 0, k = k0, x = 0, y = 0; const n = 2000, h = 1 / n; for (let i = 0; i < n; i++) { const a = -q * Math.cos(th), t2 = th + h / 2 * k, b = -q * Math.cos(t2), tm = th + h / 2 * k + h * h / 8 * a; x += h * Math.cos(tm); y += h * Math.sin(tm); th += h * k + h * h / 2 * a; k += h * b; } return [k, y, 1 - x]; }; let a = 0, b = 2 * q; for (let i = 0; i < 60; i++) { const c = (a + b) / 2; if (go(c)[0] > 0) b = c; else a = c; } return go((a + b) / 2).slice(1); };
const [eW, eU] = elastica(2);
add('BEND', 'Cantilever bent far over', { source: 'Elastica integrated here for PL²/EI = 2; agrees with Mattiasson (1981), 0.4935 and 0.1606', target: eW, unit: 'm', how: '1 m long, 50 x 10 mm, P = 2EI/L², large deflection on, as a solid; then as beams and as a shell',
  async run() {
    const P = 2 * 2e11 * 0.05 * 1e-6 / 12, set = { large: true, sub0: 10, subMin: 5 }, mats = [mat({ nu: 0 })], also = {};
    const m = new Model({ parts: [shape('solid', 'box', { x: 1, y: 0.05, z: 0.01 })], mats, mesh: { size: 0.025 } }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2;
    await m.solve('static', [L('fixed', { scope: m.F([b[0], y, z]) }), L('force', { scope: m.F([b[3], y, z]), mag: P })], set); const v = -m.at('u.z', [b[3], y, z]); also['solid, inward'] = [-m.at('u.x', [b[3], y, z]), eU];
    const l = new Model({ parts: [shape('line', 'beamLine', {}, { sec: 'rect', dims: [[0.05], [0.01]] })], mats, mesh: { size: 0.05 } }); await l.solve('static', [L('fixed', { scope: l.V([0, 0, 0]) }), L('force', { scope: l.V([1, 0, 0]), mag: P })], set); also['beams, down'] = [-l.at('u.z', [1, 0, 0]), eW]; also['beams, inward'] = [-l.at('u.x', [1, 0, 0]), eU];
    const s = new Model({ parts: [shape('surface', 'sheet', { x: 1, y: 0.05 }, { thick: 0.01 })], mats, mesh: { size: 0.025 } }), c = s.gp('p').bbox, yc = (c[1] + c[4]) / 2; await s.solve('static', [L('fixed', { scope: s.E([c[0], yc, 0]) }), L('force', { scope: s.E([c[3], yc, 0]), mag: P })], set); also['shell, down'] = [-s.at('u.z', [c[3], yc, 0]), eW]; also['shell, inward'] = [-s.at('u.x', [c[3], yc, 0]), eU];
    return { m, value: v, also, applied: [0, 0, -P] };
  } });
const Es = 2e11 / (2 * (1 - 0.09));
add('HERTZ', 'Ball pressed on a block', { source: 'Hertz: p₀ = 2aE*/(πR), F = 4E*a³/(3R)', target: 2 * 0.004 * Es / (PI * 0.05) / 1e6, unit: 'MPa', how: 'Axisymmetric: half disc R 50 mm on a block, both steel, frictionless contact, 187.5 kN for a contact radius of 4 mm, elements 0.4 mm there; largest contact pressure',
  async run() {
    const R = 0.05, F = 4 * Es * 0.004 ** 3 / (3 * R), a0 = 0.012 / R, pts = [...arc(R, -PI / 2, -PI / 2 + a0, 30, [0, R]), ...arc(R, -PI / 2 + a0, 0, 24, [0, R]).slice(1), [0, R]];
    const m = new Model({ parts: [shape('surface', 'sheetProfile', { pts }, { id: 'b', flat: 'axi' }), shape('surface', 'sheetProfile', { pts: [[0, -0.1], [0.1, -0.1], [0.1, 0], [0.012, 0], [0, 0]] }, { flat: 'axi' })], mats: [mat({})], mesh: { size: 0.008 } });
    const near = m.if('edge', 'b', (e) => mid(e.P)[1] < 0.0016 && mid(e.P)[0] > 1e-9); m.doc.mesh.locals = [S.newMeshLocal('size', { scope: near, size: 0.0004 }), S.newMeshLocal('size', { scope: m.E([0.006, 0, 0]), size: 0.0004 })];
    const c = S.newConnection('contact', { a: near, b: m.E([0.006, 0, 0]), type: 'frictionless' }); m.doc.connections = [c];
    await m.solve('static', [L('fixed', { scope: m.E([0.05, -0.1, 0]) }), L('disp', { scope: m.E('b', [0, R / 2, 0]), ux: 0 }), L('force', { scope: m.E('b', [0.025, R, 0]), mag: F, dir: [0, -1, 0] })], { sub0: 4, subMin: 2 });
    const f = m.field('c.pressure'), q = m.r.sets.at(-1).contact[c.id]; return { m, value: f.max / 1e6, held: [0, m.held()[1], 0], applied: [0, -F, 0], also: { 'contact force, kN': [Math.hypot(...q.F) / 1e3, F / 1e3] }, note: 'only Y is compared: radial push summed round the axis is not a force' };
  } });
const Ab = PI * 25e-6, Aj = PI * (144 - 36) * 1e-6;
add('HERTZ3', 'Ball on a block in 3D', { slow: true, source: 'Hertz, as above', target: 2 * 0.006 * Es / (PI * 0.05) / 1e6, unit: 'MPa', how: 'Sphere R 50 mm on a 100 x 100 x 40 block, tetrahedra with 2 mm elements near the contact, frictionless, body force 633 kN for a contact radius of 6 mm, weak springs; largest contact pressure',
  async run() {
    const R = 0.05, F = 4 * Es * 0.006 ** 3 / (3 * R), m = new Model({ parts: [shape('solid', 'box', { x: 0.1, y: 0.1, z: 0.04 }), shape('solid', 'sphere', { r: R }, { id: 'b' })], mats: [mat({})], mesh: { size: 0.02, method: 'tet' } }), a = m.gp('p').bbox, g = m.gp('b').bbox, c = [(a[0] + a[3]) / 2, (a[1] + a[4]) / 2, a[5]]; m.doc.parts[1].place.t = [c[0] - (g[0] + g[3]) / 2, c[1] - (g[1] + g[4]) / 2, a[5] - g[2]]; m.geom = TR.geom.build(m.doc, {});
    m.doc.mesh.locals = [S.newMeshLocal('size', { scope: m.B('p', 'b'), how: 'sphere', c, r: 0.009, size: 0.002 })]; const up = m.if('face', 'p', (f) => f.n && f.n[2] > 0.9), low = m.if('face', 'p', (f) => f.n && f.n[2] < -0.9);
    const k = S.newConnection('contact', { a: { kind: 'face', items: m.gp('b').faces.map((f) => ['b', f.id]) }, b: up, type: 'frictionless' }); m.doc.connections = [k]; await m.solve('static', [L('fixed', { scope: low }), L('force', { scope: m.B('b'), mag: F })], { weak: 'on', sub0: 4, subMin: 2 });
    const q = m.r.sets.at(-1).contact[k.id]; return { m, value: m.field('c.pressure').max / 1e6, applied: [0, 0, -F], also: { 'contact force, kN': [Math.hypot(...q.F) / 1e3, F / 1e3] } };
  } });
add('BOLT', 'Preloaded bolt that then takes a pull', { source: 'Shigley, joint stiffness: bolt force = Fi + P kb/(kb + kj)', target: 10000 + 6000 * Ab / (Ab + Aj), unit: 'N', how: 'Round bolt 10 mm through a sleeve 12/24 mm, 40 long, between two stiff plates, all bonded; 10 kN preload, then 6 kN on the top plate',
  async run() {
    const at = (z) => ({ place: { t: [0, 0, z], r: [0, 0, 0] } }), m = new Model({ parts: [shape('solid', 'cyl', { r: 0.005, h: 0.04 }, { id: 'b', ...at(0) }), shape('solid', 'tube', { ro: 0.012, ri: 0.006, h: 0.04 }, { id: 's', ...at(0) }), shape('solid', 'cyl', { r: 0.012, h: 0.01 }, { id: 'lo', mat: 'x', ...at(-0.01) }), shape('solid', 'cyl', { r: 0.012, h: 0.01 }, { id: 'hi', mat: 'x', ...at(0.04) })], mats: [mat({ nu: 0 }), mat({ id: 'x', E: 2e14, nu: 0 })], mesh: { size: 0.003 } });
    const z0 = m.gp('b').bbox[2]; m.doc.connections = TR.contact.detect(m.geom).map((c) => S.newConnection('contact', { a: c.a, b: c.b })); const bolt = L('bolt', { scope: m.if('face', 'b', (f) => f.type === 'cylinder'), F: 10000 });
    const r = await m.solve('static', [L('fixed', { scope: m.if('face', 'lo', (f) => f.c[2] < m.gp('lo').bbox[2] + 1e-9) }), bolt, L('force', { scope: m.if('face', 'hi', (f) => f.c[2] > m.gp('hi').bbox[5] - 1e-9), mag: { tab: [[0, 0], [1, 0], [2, 6000]] }, dir: [0, 0, 1] })], { steps: 2 }), i = r.sets.findIndex((s) => Math.abs(s.t - 1) < 1e-9), at2 = (p, x, set) => m.at('s.zz', p, { part: x, set });
    const N = Ab * at2([0, 0, z0 + 0.01], 'b'), N1 = Ab * at2([0, 0, z0 + 0.01], 'b', i), j1 = at2([0.009, 0, z0 + 0.02], 's', i) / 1e6; return { m, value: N, applied: [0, 0, 6000], also: { 'after preload, N': [N1, 10000], 'sleeve after preload, MPa': [j1, -0.01 / Aj] }, note: m.doc.connections.length + ' contacts found by itself; reported for the bolt: ' + JSON.stringify(r.sets.at(-1).react[bolt.id], (k, v) => (typeof v === 'number' ? +v.toPrecision(5) : v)) };
  } });
const life = (sa) => { const t = S.library[0].sn; for (let i = 0; i + 1 < t.length; i++) if (sa <= t[i][1] && sa >= t[i + 1][1]) return t[i][0] * (t[i + 1][0] / t[i][0]) ** (Math.log(t[i][1] / sa) / Math.log(t[i][1] / t[i + 1][1])); return NaN; };
const sPeak = KtHole(0.2) * 60e6, sAlt = sPeak / 2 / (1 - sPeak / 2 / 4.6e8);
add('LIFE', 'Fatigue life at a hole, by hand', { source: 'Peterson Kt, Goodman, and log-log interpolation of the material’s own S-N points', target: life(sAlt), unit: 'cycles', how: 'Strip with a hole as above, 60 MPa gross, zero to peak, Goodman; shortest life',
  async run() {
    const m = new Model({ parts: [shape('surface', 'sheet', { x: 0.2, y: 0.1, r: 0.01 }, { flat: 'pstress', thick: 0.002 })], mats: [Object.assign(JSON.parse(JSON.stringify(S.library[0])), { id: 'm' })], mesh: { size: 0.004 } }), b = m.gp('p').bbox, y = (b[1] + b[4]) / 2; m.doc.mesh.locals = [S.newMeshLocal('size', { scope: m.if('edge', 'p', (e) => e.type === 'circle'), size: 0.001 })];
    await m.solve('static', [L('disp', { scope: m.E([b[0], y, 0]), ux: 0 }), L('disp', { scope: m.V([b[0], b[1], 0]), uy: 0 }), L('force', { scope: m.E([b[3], y, 0]), mag: 12000, dir: [1, 0, 0] })]);
    const o = (show, x) => m.field(S.newResult('fatigue', Object.assign({ show, loading: 'zero' }, x))), f = o('life'), g = m.field('s.vm').max; const own = life(g / 2 / (1 - g / 2 / 4.6e8));
    return { m, value: f.min, applied: [12000, 0, 0], also: { 'hand life from the stress it found': [f.min, own], 'alternating stress, MPa': [o('alt').max / 1e6, sAlt / 1e6], 'fully reversed life': [o('life', { loading: 'rev' }).min, life(sPeak)] } };
  } });

/* ---------------- trying to break it ---------------- */
const beamAt = (s) => new Model({ parts: [shape('solid', 'box', { x: 10 * s, y: 1 * s, z: 0.5 * s })], mats: [mat({ nu: 0 })], mesh: { size: 0.25 * s } });
const ends = (m, id = 'p') => { const b = m.gp(id).bbox, y = (b[1] + b[4]) / 2, z = (b[2] + b[5]) / 2; return { b, y, z, a: [b[0], y, z], e: [b[3], y, z], top: [(b[0] + b[3]) / 2, y, b[5]] }; };
/* runs f and gives back what the person would be told */
const told = async (f) => { try { const r = await f(); return { r, text: (r.warnings || []).join(' ') }; } catch (e) { return { e, text: e.message + (e.hint ? ' | ' + e.hint : ''), plain: !!e.plain }; } };
add('INCH', 'A part drawn in inches', { source: 'PL³/3EI + 1.2 PL/GA with E 29e6 psi, 10 x 1 x 0.5 in, 100 lbf', target: 100 * 1000 / (3 * 29e6 * 0.125 / 12) + 1.2 * 100 * 10 / (14.5e6 * 0.5), unit: 'in', how: 'Every number goes in through TR.fromShown and comes out through TR.toShown in the inch system',
  async run() {
    const I = (v, q) => TR.fromShown(v, q, 'in'), m = new Model({ units: 'in', parts: [shape('solid', 'box', { x: I(10, 'length'), y: I(1, 'length'), z: I(0.5, 'length') })], mats: [mat({ nu: 0, E: I(29e6, 'stress'), rho: I(0.2836, 'density') })], mesh: { size: I(0.25, 'length') } }), q = ends(m);
    await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F(q.e), mag: I(100, 'force') })]); const u = -TR.toShown(m.at('u.z', q.e), 'length', 'in'), s = TR.toShown(m.at('s.xx', q.top), 'stress', 'in'), F = m.held();
    await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('gravity', {})]); const w = TR.toShown(m.held()[2], 'force', 'in');
    return { m, value: u, held: F, applied: [0, 0, -I(100, 'force')], also: { 'top stress half way, psi': [s, 100 * 5 * 0.25 / (0.125 / 12)], 'weight, lbf': [w, 0.2836 * 5], '212 °F in kelvin': [I(212, 'temp'), 373.15], '1 kip/in in N/m': [TR.fromShown(1, 'stiffness', 'inksi'), 175126.8], '100 Btu/hr·ft² in W/m²': [I(100, 'heatFlux'), 315.459], '1 Btu/lb·°F in J/kg·K': [I(1, 'specificHeat'), 4186.8] } };
  } });
add('SCALE', 'Same beam a million times smaller and a hundred times bigger', { source: 'Deflection over length can’t depend on size when load goes with size²', target: 1, unit: '-', how: 'Block 10 x 1 x 0.5 at 1 µm, at 1 m and at 100 m per unit',
  async run() {
    const go = async (s) => { const m = beamAt(s), q = ends(m); await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F(q.e), mag: 1e6 * s * s })]); return [-m.at('u.z', q.e) / s, m]; };
    const one = await go(1), tiny = await go(1e-6), big = await go(100); return { m: one[1], value: tiny[0] / one[0], applied: [0, 0, -1e6], also: { '100 times bigger': [big[0] / one[0], 1], 'tiny, reaction': [tiny[1].held()[2], 1e-6] }, note: 'nodes ' + [one, tiny, big].map((q) => q[1].nn).join(' ') };
  } });
add('STACK', 'Three blocks joined by automatic contact', { source: 'Bonded blocks act as one bar: PL³/3EI + 1.2 PL/GA', target: 1e3 * (1e4 * 0.3 ** 3 / (3 * 2e11 * 0.02 * 0.02 ** 3 / 12) + 1.2 * 1e4 * 0.3 / (1e11 * 4e-4)) / 10, unit: 'mm', how: 'Three 100 mm blocks end to end, middle one meshed finer, TR.contact.detect, 1000 N at the end',
  async run() {
    const B = (id, i) => shape('solid', 'box', { x: 0.1, y: 0.02, z: 0.02 }, { id, place: { t: [0.1 * i, 0, 0], r: [0, 0, 0] } }), m = new Model({ parts: [B('p', 0), B('q', 1), B('r', 2)], mats: [mat({ nu: 0 })], mesh: { size: 0.007 } }); m.doc.mesh.locals = [S.newMeshLocal('size', { scope: m.B('q'), size: 0.005 })];
    m.doc.connections = TR.contact.detect(m.geom).map((c) => S.newConnection('contact', { a: c.a, b: c.b })); const q = ends(m), e = ends(m, 'r');
    await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F('r', e.e), mag: 1000 })]); return { m, value: -1e3 * m.at('u.z', e.e), applied: [0, 0, -1000], note: m.doc.connections.length + ' contacts found' };
  } });
let cad = null;
const readStep = async (name) => { const v = path.join(__dirname, '..', '..', 'vendor'); if (!cad) cad = TR.step.load(async () => fs.readFileSync(path.join(v, 'occt-import-js.wasm.js')), { factory: require(path.join(v, 'occt-import-js.js')) }); await cad; return TR.io.read(name, fs.readFileSync(path.join(__dirname, '..', '..', 'samples', name))); };
const opened = async (name, mesh) => { const r = await readStep(name); const assets = r.assets || { f: r.asset }, parts = r.parts.map((p, i) => S.newPart(p.kind || 'solid', Object.assign({ type: 'file', asset: 'f', body: i }, p.src), { id: i ? 'p' + i : 'p', mat: 'm' })); return new Model({ parts, assets, mesh }); };
add('CAD', 'STEP plate, bolted down and pushed', { source: 'Balance: the holes must push back with the load', target: 1e4, unit: 'N', how: 'samples/boss-plate.step, the four small holes fixed, 10 kN down on the highest flat face',
  async run() {
    const m = await opened('boss-plate.step', {}), f = m.gp('p').faces, holes = f.filter((q) => q.type === 'cylinder' && Math.abs(q.r - 0.0033) < 1e-5), top = f.filter((q) => q.type === 'plane' && q.n[2] > 0.99).sort((a, b) => b.c[2] - a.c[2])[0];
    await m.solve('static', [L('fixed', { scope: { kind: 'face', items: holes.map((q) => ['p', q.id]) } }), L('force', { scope: { kind: 'face', items: [['p', top.id]] }, mag: 1e4 })]); const F = m.held(), V = m.mesh.blocks.map((b) => { let v = 0; for (let e = 0; e < b.ne; e++) { const x = new Float64Array(3 * TR.ET[b.type].npe); for (let i = 0; i < TR.ET[b.type].npe; i++) for (let c = 0; c < 3; c++) x[3 * i + c] = m.mesh.X[3 * b.conn[e * TR.ET[b.type].npe + i] + c]; v += TR.el.vol(b.type, x, {}); } return v; }).reduce((a, b) => a + b, 0);
    return { m, value: F[2], applied: [0, 0, -1e4], also: { 'meshed volume, mm³': [V * 1e9, m.gp('p').vol * 1e9] }, note: `${holes.length} holes, peak ${(m.field('s.vm').max / 1e6).toFixed(0)} MPa, ${m.mesh.blocks.map((b) => b.type + ' ' + b.ne).join(', ')}` };
  } });
add('LUG', 'STEP lug and pin with automatic contact', { source: 'Balance: the lug base must push back with the load', target: 5000, unit: 'N', how: 'samples/lug-pin.step, contacts found by itself, pin pulled up 5 kN on its two ends, lug base fixed',
  async run() {
    const m = await opened('lug-pin.step', {}); m.doc.connections = TR.contact.detect(m.geom).map((c) => S.newConnection('contact', { a: c.a, b: c.b })); const f = m.gp('p').faces, pin = m.gp('p1').faces.filter((q) => q.type === 'plane'), base = f.filter((q) => q.type === 'plane').sort((a, b) => a.c[2] - b.c[2])[0];
    await m.solve('static', [L('fixed', { scope: { kind: 'face', items: [['p', base.id]] } }), L('force', { scope: { kind: 'face', items: pin.map((q) => ['p1', q.id]) }, mag: 5000, dir: [0, 0, 1] })]);
    return { m, value: -m.held()[2], applied: [0, 0, 5000], note: `${m.doc.connections.length} contacts, lug base normal ${base.n.map((q) => q.toFixed(1))}, pin move ${(m.at('u.z', m.gp('p1').c, { part: 'p1' }) * 1e6).toFixed(2)} µm, peak ${(m.field('s.vm').max / 1e6).toFixed(0)} MPa` };
  } });
const yes = (ok) => (ok ? 1 : 0);
add('LOOSE', 'Nothing holds the part', { source: 'Must stop with a clear message', target: 1, unit: 'ok', how: 'Block with a force and no support', async run() { const m = beamAt(0.01), t = await told(() => m.solve('static', [L('force', { scope: m.F(ends(m).e), mag: 100 })])); return { m, value: yes(t.e && t.plain), note: t.text }; } });
add('SLIDE', 'Held in two directions only', { source: 'Must stop, and name the free direction', target: 1, unit: 'ok', how: 'Block on frictionless faces below and behind, pushed along the free way', async run() { const m = beamAt(0.01), q = ends(m), t = await told(() => m.solve('static', [L('frictionless', { scope: m.F([q.top[0], q.y, q.b[2]], [q.top[0], q.b[1], q.z]) }), L('force', { scope: m.F(q.e), mag: 100, dir: [1, 0, 0] })])); return { m, value: yes(t.e && t.plain), note: t.text }; } });
const goneCase = (label, pick, kind) => async () => { const m = beamAt(0.01), q = ends(m), t = await told(() => m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F(q.e), mag: 100 }), Object.assign(kind === 'fixed' ? L('fixed', {}) : L('force', { mag: 1000 }), { name: label, scope: pick })])); return { m, value: yes(t.text.includes(label)), note: t.text || `No word about it. Reaction ${m.held()[2].toFixed(1)} N, so the load was dropped in silence` }; };
add('GONE', 'A load on a face that no longer exists', { source: 'Must say so', target: 1, unit: 'ok', how: 'Second force of 1000 N on face 99', run: goneCase('Lost force', { kind: 'face', items: [['p', 99]] }) });
add('GONE2', 'A load on a part that was deleted', { source: 'Must say so', target: 1, unit: 'ok', how: 'Second force on a face of a part that isn’t there', run: goneCase('Lost force', { kind: 'face', items: [['zz', 1]] }) });
add('GONE3', 'A load with half its faces gone', { source: 'Must say so', target: 1, unit: 'ok', how: 'Second force on the end face and on face 99', run: goneCase('Half force', { kind: 'face', items: [['p', 99], ['p', 1]] }) });
add('GONE4', 'A support on a face that no longer exists', { source: 'Must say so', target: 1, unit: 'ok', how: 'Second fixed support on face 99', run: goneCase('Lost support', { kind: 'face', items: [['p', 99]] }, 'fixed') });
add('EMPTY', 'A load with nothing picked', { source: 'Must say so', target: 1, unit: 'ok', how: 'Second force with an empty scope', run: goneCase('Empty force', null) });
add('CLASH', 'One face held still and moved at once', { source: 'Must say the two supports disagree', target: 1, unit: 'ok', how: 'Fixed support and a 1 mm displacement on the same face', async run() { const m = beamAt(0.01), q = ends(m), t = await told(() => m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('disp', { scope: m.F(q.a), uz: 1e-3 }), L('fixed', { scope: m.F(q.e) })])); return { m, value: yes(t.text), note: t.text || 'No warning. The face moved ' + (1e3 * m.at('u.z', q.a)).toFixed(3) + ' mm' }; } });
add('OVER', 'Supports that repeat each other', { source: 'PL/AE, repeated supports must not change it', target: 1e6 * 1e4 * 0.1 / (2e11 * 0.01 * 0.005), unit: 'µm', how: 'Fixed, frictionless, cylinder-free and remote supports all on the same end, joint edges shared by two more frictionless faces', async run() { const m = beamAt(0.01), q = ends(m), a = m.F(q.a); await m.solve('static', [L('fixed', { scope: a }), L('frictionless', { scope: a }), L('disp', { scope: a, ux: 0, uy: 0 }), L('frictionless', { scope: m.F([q.top[0], q.y, q.b[2]], [q.top[0], q.b[1], q.z]) }), L('force', { scope: m.F(q.e), mag: 1e4, dir: [1, 0, 0] })]); return { m, value: 1e6 * m.at('u.x', q.e), applied: [1e4, 0, 0] }; } });

/* ---------------- more places a person could be misled ---------------- */
const cylCs = Object.assign(S.defaults(S.coord), { id: 'c', type: 'cyl' });
add('PRESS', 'Press fit of two rings', { source: 'Lamé rings of one material: p = Eδ (b²-a²)(c²-b²) / (2b³(c²-a²))', target: 2e11 * 5e-5 * (0.075 ** 2 - 0.05 ** 2) * (0.1 ** 2 - 0.075 ** 2) / (2 * 0.075 ** 3 * (0.1 ** 2 - 0.05 ** 2)) / 1e6, unit: 'MPa', how: 'Rings 50/75 and 75/100 mm, quarter model, frictionless contact with a 0.05 mm overlap; average contact pressure',
  async run() {
    const ring = (id, a, b) => shape('solid', 'revolve', { pts: [[a, 0], [b, 0], [b, 0.02], [a, 0.02]], deg: PI / 2 }, { id }), m = new Model({ parts: [ring('p', 0.05, 0.075), ring('o', 0.075, 0.1)], mesh: { size: 0.006 }, coords: [cylCs] }), cy = (id) => m.if('face', id, (f) => f.type === 'cylinder' && Math.abs(f.r - 0.075) < 1e-6), cut = (id) => m.if('face', id, (f) => f.type === 'plane' && f.c[2] < 0.0101);
    const c = S.newConnection('contact', { a: cy('p'), b: cy('o'), type: 'frictionless', offset: 'offset', offBy: 5e-5 }); m.doc.connections = [c]; await m.solve('static', [L('frictionless', { scope: cut('p') }), L('frictionless', { scope: cut('o') })], {});
    const p = [0.1 * Math.SQRT1_2, 0.1 * Math.SQRT1_2, 0.01], q = m.r.sets.at(-1).contact[c.id], P = 2e11 * 5e-5 * (0.075 ** 2 - 0.05 ** 2) * (0.1 ** 2 - 0.075 ** 2) / (2 * 0.075 ** 3 * 0.0075), avg = Array.from(q.p).filter((x) => x > 0); return { m, value: avg.reduce((a, b) => a + b, 0) / avg.length / 1e6, also: { 'hoop stress outside, MPa': [m.at('s.yy', p, { cs: 'c', part: 'o' }) / 1e6, 2 * P * 0.075 ** 2 / (0.01 - 0.075 ** 2) / 1e6] }, applied: [0, 0, 0], scale: P * 0.075 * 0.02 };
  } });
add('SHAFT', 'Round shaft in twist', { source: 'τ = 2T/(πr³), φ = TL/(GJ)', target: 2 * 100 / (PI * 1e-6) / 1e6, unit: 'MPa', how: 'Cylinder r 10, 100 long, 100 N·m on the free end; shear half way up at the surface',
  async run() {
    const m = new Model({ parts: [shape('solid', 'cyl', { r: 0.01, h: 0.1 })], mesh: { size: 0.004 }, coords: [cylCs] }), z0 = m.gp('p').bbox[2], pl = (z) => m.if('face', 'p', (f) => f.type === 'plane' && Math.abs(f.c[2] - z) < 1e-6);
    await m.solve('static', [L('fixed', { scope: pl(z0) }), L('moment', { scope: pl(z0 + 0.1), mag: 100, dir: [0, 0, 1] })]); const c = Math.cos(0.4), s = Math.sin(0.4);
    return { m, value: m.at('s.yz', [0.01 * c, 0.01 * s, z0 + 0.05], { cs: 'c' }) / 1e6, also: { 'twist, rad': [m.at('u.y', [0.01, 0, z0 + 0.1]) / 0.01, 100 * 0.1 / (2e11 / 2.6 * PI / 2 * 1e-8)] }, applied: [0, 0, 0], scale: 1e4 };
  } });
add('TAUT', 'Bar under tension rings higher', { source: 'f = (1/2L)√(T/m)·√(1 + π²EI/(TL²))', target: 0.5 * Math.sqrt(20000 / 0.785) * Math.sqrt(1 + PI ** 2 * (2e11 * 1e-8 / 12) / 20000), unit: 'Hz', how: 'Beam line 1 m, 10 mm square, pinned, 20 kN static pull, modal started from it',
  async run() { const m = new Model({ parts: [shape('line', 'beamLine', {}, { sec: 'rect', dims: [[0.01], [0.01]] })], mesh: { size: 0.05 } }), sup = () => [L('disp', { scope: m.V([0, 0, 0]), ux: 0, uy: 0, uz: 0 }), L('fixedRot', { scope: m.V([0, 0, 0]), ry: false, rz: false }), L('disp', { scope: m.V([1, 0, 0]), uy: 0, uz: 0 })]; await m.solve('static', [...sup(), L('force', { scope: m.V([1, 0, 0]), mag: 20000, dir: [1, 0, 0] })]); const from = m.a.id; await m.solve('modal', sup(), { nModes: 2 }, { from }); const own = hz(m)[0]; let none; try { await m.solve('modal', [], { nModes: 2 }, { from }); none = hz(m)[0]; } catch (e) { none = NaN; } return { m, value: own, note: 'with no supports repeated in the modal analysis: ' + none.toFixed(2) + ' Hz' }; } });
add('WARM', 'Stress from a solved temperature field', { source: 'Plate held flat: σ = -EαΔT/(1-ν) on the hot face', target: -2e11 * 1.2e-5 * 100 / 0.7 / 1e6, unit: 'MPa', how: 'Block 100 x 100 x 10, one face 22 °C, other 122 °C, static analysis started from that, edges frictionless',
  async run() { const m = new Model({ parts: [shape('solid', 'box', { x: 0.1, y: 0.1, z: 0.01 })], mesh: { size: 0.01 } }), f = m.gp('p').faces, bot = m.if('face', 'p', (q) => q.n[2] < -0.9), top = m.if('face', 'p', (q) => q.n[2] > 0.9), b = m.gp('p').bbox, x = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2]; await m.solve('thermal', [L('temp', { scope: bot, T: 295.15 }), L('temp', { scope: top, T: 395.15 })]); const from = m.a.id; await m.solve('static', [L('frictionless', { scope: m.if('face', 'p', (q) => Math.abs(q.n[2]) < 0.1) }), L('frictionless', { scope: bot })], {}, { from }); return { m, value: m.at('s.xx', [...x, b[5]]) / 1e6, also: { 'cold face, share of hot': [m.at('s.xx', [...x, b[2]]) / -3.42857e8, 0] }, applied: [0, 0, 0], scale: 3e5 }; } });
add('TURN', 'Same beam turned in space', { source: 'Turning a part can’t change its answer', target: 1, unit: '-', how: 'Cantilever placed at angles 0.3, 0.5, 0.7 with the force given in its own axes; tip motion over the straight one',
  async run() {
    const go = async (r) => { const R = TR.rot(...r), col = (i) => [R[i], R[3 + i], R[6 + i]], m = new Model({ parts: [shape('solid', 'box', {}, { place: { t: [0.2, -0.1, 0.4], r } })], mesh: { size: 0.005 }, coords: [Object.assign(S.defaults(S.coord), { id: 'c', o: [0.2, -0.1, 0.4], x: col(0), z: col(2) })] }), f = m.gp('p').faces, d = (q) => q.c.reduce((a, v, i) => a + v * col(0)[i], 0), s = f.slice().sort((a, b) => d(a) - d(b)), it = (q) => ({ kind: 'face', items: [['p', q.id]] }); await m.solve('static', [L('fixed', { scope: it(s[0]) }), L('force', { scope: it(s.at(-1)), by: 'comp', x: 0, y: 0, z: -100, cs: 'c' })]); return [m.at('u.z', s.at(-1).c, { cs: 'c' }), m, col(2), m.field('s.vm').max]; };
    const a = await go([0, 0, 0]), b = await go([0.3, 0.5, 0.7]); return { m: b[1], value: b[0] / a[0], also: { 'largest stress': [b[3] / a[3], 1] }, applied: b[2].map((q) => -100 * q) };
  } });
add('GRAIN', 'Orthotropic part turned 90°', { source: 'PL/(E₁A): the grain goes with the part', target: 1e6 * 1e4 * 0.1 / (1.35e11 * 2e-4), unit: 'µm', how: 'Carbon/epoxy block 100 x 20 x 10 with its stiff way along the length, placed along global Y and pulled',
  async run() { const lib = JSON.parse(JSON.stringify(S.library.find((q) => q.id === 'cfrp'))), go = async (a) => { const m = new Model({ parts: [shape('solid', 'box', {}, { place: { t: [0, 0, 0], r: [0, 0, a] } })], mats: [Object.assign(lib, { id: 'm' })], mesh: { size: 0.005 } }), u = [Math.round(Math.cos(a)), Math.round(Math.sin(a)), 0], f = m.gp('p').faces.slice().sort((p, q) => TR.v3.dot(p.c, u) - TR.v3.dot(q.c, u)), it = (q) => ({ kind: 'face', items: [['p', q.id]] }); await m.solve('static', [L('fixed', { scope: it(f[0]) }), L('force', { scope: it(f.at(-1)), mag: 1e4, dir: u })]); return [m, 1e6 * m.at(a ? 'u.y' : 'u.x', f.at(-1).c)]; }; const s = await go(0), t = await go(PI / 2); return { m: t[0], value: t[1], also: { 'not turned': [s[1], 1e6 * 1e4 * 0.1 / (1.35e11 * 2e-4)] }, applied: [0, 1e4, 0] }; } });
/* angle 50 x 50 x 5, sharp corners, about its centroid */
const ang = (() => { const t = 5, a = 50, A1 = a * t, A2 = (a - t) * t, y = (A1 * a / 2 + A2 * t / 2) / (A1 + A2), z = (A1 * t / 2 + A2 * (t + (a - t) / 2)) / (A1 + A2); const I = a * t ** 3 / 12 + A1 * (t / 2 - z) ** 2 + t * (a - t) ** 3 / 12 + A2 * (t + (a - t) / 2 - z) ** 2, P = A1 * (a / 2 - y) * (t / 2 - z) + A2 * (t / 2 - y) * (t + (a - t) / 2 - z); return { I: I * 1e-12, P: P * 1e-12 }; })();
add('ANGLE', 'Angle section bends sideways too', { source: 'Unsymmetric bending: u = PL³/3E · I/(I² - Iyz²)', target: 1e3 * 100 / (3 * 2e11) * ang.I / (ang.I ** 2 - ang.P ** 2), unit: 'mm', how: 'Beam line 1 m, L 50 x 50 x 5, 100 N down on the end',
  async run() { const m = new Model({ parts: [shape('line', 'beamLine', {}, { sec: 'L', dims: [[0.05], [0.05], [0.005]] })], mesh: { size: 0.1 } }); await m.solve('static', [L('fixed', { scope: m.V([0, 0, 0]) }), L('force', { scope: m.V([1, 0, 0]), mag: 100 })]); return { m, value: -1e3 * m.at('u.z', [1, 0, 0]), also: { 'sideways, mm': [Math.abs(1e3 * m.at('u.y', [1, 0, 0])), Math.abs(1e3 * 100 / (3 * 2e11) * ang.P / (ang.I ** 2 - ang.P ** 2))] }, applied: [0, 0, -100] }; } });
add('BASE', 'Shaken base, one mass', { source: 'Transmissibility √((1+(2ζr)²)/((1-r²)²+(2ζr)²)) at r = 0.5 and at resonance', target: Math.sqrt((1 + 0.0004) / (0.75 ** 2 + 0.0004)), unit: 'g', how: 'Same mass, 1 g base motion, 2% damping; acceleration of the mass',
  async run() { const m = sdof(), f0 = wb / 2 / PI, go = async (f, method) => { await m.solve('harmonic', [m.fix(), L('baseExc', { dir: [0, 0, 1], a: G0 })], { f0: f, f1: f, nf: 1, nModes: 4, method }); return m.at('a.sum', [0.5, 0, 0], { set: 0 }) / G0; }; const a = await go(f0 / 2, 'msup'), b = await go(f0, 'msup'), c = await go(f0, 'full'), u = m.at('u.z', [0.5, 0, 0], { set: 0 }) * wb ** 2 / G0; return { m, value: a, also: { 'at resonance': [b, Math.sqrt(1 + 0.0016) / 0.04], 'full method': [c, Math.sqrt(1 + 0.0016) / 0.04], 'motion relative to the base, × ω²/g': [u, 25] } }; } });
add('SLIP', 'Block dragged with friction', { source: 'Coulomb: μN', target: 0.3 * 1e6 * 0.04 * 0.04, unit: 'N', how: 'Block on a fixed block, 1 MPa on top in step 1, then moved 0.1 mm sideways; μ = 0.3',
  async run() { const m = new Model({ parts: [shape('solid', 'box', { x: 0.08, y: 0.06, z: 0.01 }), shape('solid', 'box', { x: 0.04, y: 0.04, z: 0.01 }, { id: 't' })], mesh: { size: 0.005 } }), a = m.gp('p').bbox, b = m.gp('t').bbox; m.doc.parts[1].place.t = [(a[0] + a[3]) / 2 - (b[0] + b[3]) / 2, (a[1] + a[4]) / 2 - (b[1] + b[4]) / 2, a[5] - b[2]]; m.geom = TR.geom.build(m.doc, {}); const up = (id, s) => m.if('face', id, (q) => q.n[2] * s > 0.9); m.doc.connections = [S.newConnection('contact', { a: up('t', -1), b: up('p', 1), type: 'frictional', mu: 0.3 })]; const move = L('disp', { scope: up('t', 1), ux: { tab: [[0, 0], [1, 0], [2, 1e-4]] }, uy: 0 }); const r = await m.solve('static', [L('fixed', { scope: up('p', -1) }), move, L('pressure', { scope: up('t', 1), p: 1e6 })], { steps: 2, sub0: 4 }); return { m, value: r.sets.at(-1).react[move.id].F[0], applied: [0, 0, -1600] }; } });
add('COOL', 'Hot cube cooling in air', { source: 'Lumped mass: exp(-hAt/ρVc)', target: 22 + 78 * Math.exp(-25 * 6 * 300 / (2700 * 0.02 * 896)), unit: '°C', how: '20 mm aluminium cube from 100 °C in 22 °C air, 25 W/m²K on all faces, 300 s, automatic steps',
  async run() { const m = new Model({ parts: [shape('solid', 'box', { x: 0.02, y: 0.02, z: 0.02 })], mats: [Object.assign(JSON.parse(JSON.stringify(S.library.find((q) => q.id === 'al6061'))), { id: 'm' })], mesh: { size: 0.005 } }); await m.solve('thermalT', [L('convection', { scope: { kind: 'face', items: m.gp('p').faces.map((q) => ['p', q.id]) }, h: 25, T: 295.15 })], { t0: 373.15, tEnd: 300 }); return { m, value: m.at('T', m.gp('p').c) - 273.15, note: m.r.sets.length + ' times kept' }; } });
add('PLAIN', 'Everything left on automatic', { source: 'PL³/3EI + 1.2PL/GA; Mc/I half way', target: 1e3 * (500 * 1e-3 / (3 * 2e11 * 0.02 * 1e-6 / 12) + 1.2 * 500 * 0.1 / (2e11 / 2.6 * 2e-4)), unit: 'mm', how: 'Default block, default steel and mesh, 500 N on the end; then tetrahedra, then linear tetrahedra',
  async run() { const also = {}, go = async (mesh) => { const m = new Model({ parts: [shape('solid', 'box', {})], mats: [Object.assign(JSON.parse(JSON.stringify(S.library[0])), { id: 'm' })], mesh }), q = ends(m); await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F(q.e), mag: 500 })]); return [m, -1e3 * m.at('u.z', q.e), m.at('s.xx', q.top) / 1e6, q]; }; const T = 1e3 * (500 * 1e-3 / (3 * 2e11 * 0.02 * 1e-6 / 12) + 1.2 * 500 * 0.1 / (2e11 / 2.6 * 2e-4)), s = 500 * 0.05 * 0.005 / (0.02 * 1e-6 / 12) / 1e6, a = await go({}), b = await go({ method: 'tet' }), c = await go({ method: 'tet', order: 'linear' }); also['stress half way, MPa'] = [a[2], s]; also['quadratic tetrahedra, motion'] = [b[1], T]; also['quadratic tetrahedra, stress'] = [b[2], s]; also['linear tetrahedra, motion'] = [c[1], T]; also['linear tetrahedra, stress'] = [c[2], s];
    const q = a[3], lin = TR.post.path(a[0].doc, a[0].geom, a[0].mesh, a[0].r, { a: [q.top[0], q.y, q.b[2]], b: q.top, n: 21, field: 's.xx', linear: true }).lin; return { m: a[0], value: a[1], also, applied: [0, 0, -500], note: 'told about linear tetrahedra: ' + ([...c[0].mesh.warnings, ...c[0].r.warnings].join(' ') || 'nothing') + ' | linearized: ' + JSON.stringify(lin, (k, v) => (typeof v === 'number' ? +v.toPrecision(4) : v)).slice(0, 260) }; } });

add('THICK', 'A shell with the thickness left blank', { source: 'Must ask for a thickness, as the beam section does', target: 1, unit: 'ok', how: 'Default sheet, thickness 0 and then empty',
  async run() { const out = []; let m; for (const t of [0, null, 0.002]) { m = new Model({ parts: [shape('surface', 'sheet', {}, { thick: t })], mesh: { size: 0.02 } }); const q = m; out.push(await told(async () => { const r = await q.solve('static', [L('fixed', { scope: { kind: 'edge', items: [['p', 3]] } }), L('pressure', { scope: { kind: 'face', items: [['p', 0]] }, p: 100 })]); r.top = q.field('s.vm').max; return r; })); } return { m, value: yes(out[0].text && out[1].text), note: out[0].text || `Solved without a word as if 1 m thick: ${out[0].r.top.toFixed(1)} Pa, where 2 mm gives ${out[2].r.top.toExponential(2)} Pa` }; } });
const noted = (m) => TR.post.summary(m.doc, m.geom, m.mesh, m.r).warnings.filter((w) => /differ|held/.test(w)).join(' ');
add('FALSE1', 'Pressure inside a closed ring', { source: 'Loads that cancel are in balance: no warning', target: 1, unit: 'ok', how: 'Full tube, 100 MPa in the bore, cylindrical support outside; what the results summary says about balance',
  async run() { const m = new Model({ parts: [shape('solid', 'tube', { ro: 0.2, ri: 0.1, h: 0.05 })], mesh: { size: 0.03 } }), c = (t) => m.if('face', 'p', (f) => f.type === 'cylinder' && t(f.r)); await m.solve('static', [L('cylSup', { scope: c((r) => r > 0.15), radial: 'free', axial: 'fixed', tangential: 'fixed' }), L('pressure', { scope: c((r) => r < 0.15), p: 1e8 })]); const t = noted(m); return { m, value: yes(!t), applied: [0, 0, 0], scale: 1e6, note: t }; } });
add('FALSE2', 'Axisymmetric model in balance', { source: 'Balance along the axis is what counts', target: 1, unit: 'ok', how: 'Axisymmetric block 100 x 20 on a fixed base with 1 MPa on top',
  async run() { const m = new Model({ parts: [shape('surface', 'sheet', { x: 0.1, y: 0.02 }, { flat: 'axi', place: { t: [0, 0, 0], r: [0, 0, 0] } })], mesh: { size: 0.005 } }); const b0 = m.gp('p').bbox; m.doc.parts[0].place.t = [-b0[0], -b0[1], 0]; m.geom = TR.geom.build(m.doc, {}); await m.solve('static', [L('fixed', { scope: m.E([0.05, 0, 0]) }), L('pressure', { scope: m.E([0.05, 0.02, 0]), p: 1e6 })]); const t = noted(m), F = m.held(); return { m, value: yes(!t), held: [0, F[1], 0], applied: [0, -1e6 * PI * 0.01, 0], note: t + ' Reaction X ' + F[0].toFixed(0) + ' N' }; } });
add('PREFREE', 'Prestressed modal with its supports forgotten', { source: 'Must take over the supports or say none are there', target: 1, unit: 'ok', how: 'Static with a fixed end, then a modal started from it with no supports of its own',
  async run() { const m = beamAt(0.01), q = ends(m); await m.solve('static', [L('fixed', { scope: m.F(q.a) }), L('force', { scope: m.F(q.e), mag: 100, dir: [1, 0, 0] })]); const from = m.a.id, t = await told(() => m.solve('modal', [], { nModes: 7 }, { from })); return { m, value: yes(t.text), note: t.text || 'Not a word. Modes ' + Array.from(hz(m)).map((f) => f.toFixed(0)).join(' ') + ' Hz' }; } });
