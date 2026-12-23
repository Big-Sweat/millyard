/* whole Quick and impact runs with the browser engine and the desktop one; used by native.test.js */
const S = () => globalThis.TR.schema;
const same = async (la, f) => { la.use('wasm'); const w = await f(); la.use('native'); return [w, await f()]; };
exports.quick = async function (TR, la, ok, diff) {
  const Q = TR.quick, F = Q.newFeature, M = Q.newMark, steel = TR.schema.library[0], model = (features, marks, o) => Object.assign(Q.newModel(), { features, marks }, o);
  const run = async (m, o) => Q.solve(Object.assign({ model: m, mat: steel, level: 0, warm: false, keep: false }, o));
  const bracket = () => model([F('block', { id: 'a', p: { x: 0.08, y: 0.05, z: 0.008 } }), F('block', { id: 'b', at: [-0.036, 0, 0], p: { x: 0.008, y: 0.05, z: 0.06 }, blend: 0.006 }), F('hole', { id: 'h', at: [-0.032, 0, 0.045], rot: [0, Math.PI / 2, 0], p: { r: 0.006 } })], [M('held', ['h:0:0:2']), M('force', ['a:0:0:1'], { F: [0, 0, -300] })]);
  { const [w, x] = await same(la, () => run(bracket(), { tune: { cells: 60000, tris: 12000 } })); ok(w.surf.V.length === x.surf.V.length && diff(x.surf.V, w.surf.V) < 1e-5 && diff(x.u, w.u) < 2e-3 && diff(x.eq, w.eq) < 5e-3 && Math.abs(x.its[0] - w.its[0]) <= 1, 'Quick, bracket of ' + x.cells + ' cells: movement ' + diff(x.u, w.u).toExponential(1) + ', stress ' + diff(x.eq, w.eq).toExponential(1) + ', steps ' + w.its[0] + ' and ' + x.its[0]); }
  { const [w, x] = await same(la, () => run(model([F('block', { id: 'b', p: { x: 0.05, y: 0.04, z: 0.01 } })], [M('temp', ['b:0:0:4'], { T: 400 }), M('air', ['b:0:0:5'], { h: 500, T: 300 })], { study: 'heat' }))); const k = 'Tn'; ok(!!x[k] && diff(x[k], w[k]) < 1e-4, 'Quick, heat: ' + (x[k] ? diff(x[k], w[k]).toExponential(1) : Object.keys(x))); }
  { const [w, x] = await same(la, () => run(model([F('block', { id: 'b', p: { x: 0.2, y: 0.02, z: 0.01 } })], [M('held', ['b:0:0:0'])], { study: 'shake' }))), f = (r) => r.modes.slice(0, 4).map((m) => m.f); ok(diff(f(x), f(w)) < 1e-3, 'Quick, vibration: ' + f(x).map((v) => v.toFixed(0)).join(' ') + ' Hz, difference ' + diff(f(x), f(w)).toExponential(1)); }
};
exports.impact = async function (TR, la, ok, diff) {
  const lib = (id) => Object.assign(S().defaults(S().material), JSON.parse(JSON.stringify(TR.explicit.materials.find((m) => m.id === id))), { id, name: id });
  const part = (id, shape, p, mat, t) => S().newPart(S().shape[shape].kind, { type: 'shape', shape, p: Object.assign(S().defaults(S().shape[shape]), p) }, { id, name: id, mat, place: { t: t || [0, 0, 0], r: [0, 0, 0] } });
  const go = async (parts, mats, mesh, set, loads) => {
    const d = S().newDoc('t'); d.materials = mats.map(lib); d.parts = parts; Object.assign(d.mesh, { order: 'linear', method: 'hex' }, mesh);
    const a = S().newAnalysis('explicit'); Object.assign(a.set, set); a.loads = loads.map((l) => S().newLoad(l.kind, l)); d.analyses = [a];
    const c = TR.testCtx(), g = await TR.geom.build(d, {}), m = await TR.mesh.build(d, g, () => {}, c); return TR.solvers.explicit(d, g, m, a, c);
  };
  const metal = 'im-al6061', hard = 'im-4340', body = (...p) => ({ kind: 'body', items: p.map((x) => [x, 0]) }), up = [0, 0, 1];
  const tube = async (set) => { // a square tube of shells crushed between two walls
    const L = 0.05, H = 0.12, m = 12, k = 28, X = [], conn = [], id = (i, j) => (i % (4 * m)) + 4 * m * j;
    for (let j = 0; j <= k; j++) for (let i = 0; i < 4 * m; i++) { const s = (i % m) / m, c = [[s, 0], [1, s], [1 - s, 1], [0, 1 - s]][(i / m) | 0]; X.push((c[0] - 0.5) * L, (c[1] - 0.5) * L, (j / k) * H); }
    for (let j = 0; j < k; j++) for (let i = 0; i < 4 * m; i++) conn.push(id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1));
    const d = S().newDoc('t'); d.materials = [lib(metal)]; d.parts = [S().newPart('surface', { type: 'mesh' }, { id: 't', name: 'Tube', mat: metal, thick: 0.0015 })];
    const mesh = { nn: X.length / 3, X: Float64Array.from(X), blocks: [{ type: 'shl4', part: 't', ne: conn.length / 4, conn: Int32Array.from(conn), e0: 0 }], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, stats: {}, warnings: [] };
    const a = S().newAnalysis('explicit'); Object.assign(a.set, set); a.loads = [S().newLoad('rigidWall', { p: [0, 0, -1e-6], dir: up, mu: 0.4 }), S().newLoad('rigidWall', { p: [0, 0, H + 1e-6], dir: [0, 0, -1], mu: 0.4, motion: 'speed', v: 18 })]; d.analyses = [a];
    return TR.solvers.explicit(d, { parts: [{ id: 't', kind: 'surface', bodies: [], faces: [], edges: [], verts: [] }] }, mesh, a, TR.testCtx());
  };
  const cases = [
    ['bar against a wall, bricks', () => go([part('b', 'cyl', { r: 0.0032, h: 0.03 }, metal)], [metal], { size: 0.0011 }, { tEnd: 2e-5, nOut: 4, v0: [0, 0, -200] }, [{ kind: 'rigidWall', p: [0, 0, 0], dir: up, mu: 0.1 }])],
    ['two blocks meeting, eight-point bricks', () => go([part('a', 'box', { x: 0.02, y: 0.02, z: 0.01 }, metal), part('b', 'box', { x: 0.01, y: 0.01, z: 0.01 }, metal, [0, 0, 0.0105])], [metal], { size: 0.002 }, { tEnd: 2e-5, nOut: 5, hexForm: 'full' }, [{ kind: 'initVel', scope: body('b'), mag: 150, dir: [0, 0.1, -1] }])],
    ['blocks of tetrahedra', () => go([part('a', 'box', { x: 0.02, y: 0.02, z: 0.005 }, metal), part('b', 'box', { x: 0.008, y: 0.008, z: 0.008 }, metal, [0, 0, 0.0055])], [metal], { size: 0.002, method: 'tet' }, { tEnd: 1.2e-5, nOut: 5 }, [{ kind: 'initVel', scope: body('b'), mag: 150, dir: [0, 0, -1] }])],
    ['ball through a plate, elements failing', () => go([part('plate', 'box', { x: 0.03, y: 0.03, z: 0.003 }, metal), part('ball', 'sphere', { r: 0.004 }, hard, [0, 0, 0.0075])], [metal, hard], { size: 0.0015 }, { tEnd: 2.5e-5, nOut: 4 }, [{ kind: 'initVel', scope: body('ball'), mag: 900, dir: [0, 0, -1] }])],
    ['crushed tube of shells', () => tube({ tEnd: 2e-4, nOut: 4, mu: 0.2 })]];
  for (const [name, run] of cases) try {
    const [w, x] = await same(la, run), a = w.sets[w.sets.length - 1], b = x.sets[x.sets.length - 1], d = diff(b.u, a.u), v = diff(b.v, a.v), k = (r) => r.curve.energy.series[1].pts.map((p) => p[1]), gone = a.alive ? a.alive.length - a.alive.reduce((p, q) => p + q, 0) : 0;
    ok(w.stats.steps === x.stats.steps && d < 1e-6 && v < 1e-6 && diff(k(x), k(w)) < 1e-9, 'impact, ' + name + ': ' + x.stats.elements + ' elements, ' + x.stats.steps + ' steps' + (gone ? ', ' + gone + ' failed' : '') + ', movement ' + d.toExponential(1) + ', speed ' + v.toExponential(1) + (d === 0 && v === 0 ? ' (same bits)' : ''));
  } catch (e) { ok(false, 'impact, ' + name + ': ' + e.message + ' ' + (e.hint || '') + (e.plain ? '' : e.stack)); }
};
