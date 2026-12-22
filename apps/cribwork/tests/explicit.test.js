/* Impact solver against theory and published numbers. Runs in under a minute: node tests/explicit.test.js [name] */
const TR = require('./load'), S = TR.schema, only = process.argv[2];
let bad = 0;
const ok = (name, got, want, tol, unit = '') => { const e = want ? Math.abs(got / want - 1) : Math.abs(got), good = e <= tol; if (!good) bad++; console.log(`${good ? 'ok  ' : 'FAIL'} ${name}: ${(+got).toPrecision(5)}${unit}` + (want ? ` against ${(+want).toPrecision(5)}${unit} (${(100 * (got / want - 1)).toFixed(2)}%)` : ` (limit ${tol})`)); };
const mat = (id, o) => Object.assign(S.defaults(S.material), { id, name: id }, o), lib = (id) => mat(id, JSON.parse(JSON.stringify(TR.explicit.materials.find((m) => m.id === id))));
const part = (id, shape, p, m, at = [0, 0, 0], o) => S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: Object.assign(S.defaults(S.shape[shape]), p) }, Object.assign({ id, name: id, mat: m, place: { t: at, r: [0, 0, 0] } }, o));
const body = (...p) => ({ kind: 'body', items: p.map((x) => [x, 0]) }), steel = (o) => mat('s', Object.assign({ E: 2e11, nu: 0.3, rho: 7850 }, o));
async function go(mats, parts, mesh, set, loads) {
  const d = S.newDoc('t'); d.materials = mats; d.parts = parts; Object.assign(d.mesh, { order: 'linear', method: 'hex' }, mesh);
  const a = S.newAnalysis('explicit'); Object.assign(a.set, set); a.loads = loads.map((l) => S.newLoad(l.kind, l)); d.analyses = [a];
  const c = TR.testCtx(), g = await TR.geom.build(d, {}), m = await TR.mesh.build(d, g, () => {}, c), r = await TR.solvers.explicit(d, g, m, a, c);
  r.mesh = m; r.geom = g; return r;
}
/* face of a part whose centre is furthest along dir */
const faceAt = async (parts, id, dir) => { const d = S.newDoc('t'); d.parts = parts; const g = (await TR.geom.build(d, {})).parts.find((p) => p.id === id); return { kind: 'face', items: [[id, g.faces.reduce((b, f) => (TR.v3.dot(f.c, dir) > TR.v3.dot(b.c, dir) ? f : b)).id]] }; };
const cross = (t, u, at) => { const z = []; for (let i = 1; i < u.length; i++) if ((u[i - 1] - at) * (u[i] - at) < 0) z.push(t[i - 1] + ((t[i] - t[i - 1]) * (u[i - 1] - at)) / (u[i - 1] - u[i])); return z; };
const nodeNear = (m, p) => { let b = 0, d = 1e9; for (let n = 0; n < m.nn; n++) { const q = Math.hypot(m.X[3 * n] - p[0], m.X[3 * n + 1] - p[1], m.X[3 * n + 2] - p[2]); if (q < d) { d = q; b = n; } } return b; };

const T = {
  async wave() {
    const L = 0.1, a = 0.004, parts = [part('b', 'box', { x: L, y: a, z: a }, 's')], c = Math.sqrt(2e11 / 7850), v = 1e6 / (7850 * c);
    const r = await go([steel({ nu: 0 })], parts, { size: 0.001 }, { tEnd: (0.8 * L) / c, nOut: 80 }, [{ kind: 'pressure', scope: await faceAt(parts, 'b', [-1, 0, 0]), p: 1e6 }]);
    const x0 = Math.min(...Array.from({ length: r.mesh.nn }, (_, n) => r.mesh.X[3 * n])), n = nodeNear(r.mesh, [x0 + L / 2, 0, a / 2]), z = cross(r.sets.map((s) => s.t), r.sets.map((s) => s.v[3 * n]), v / 2);
    ok('stress wave speed in a bar', L / 2 / z[0], c, 0.01, ' m/s'); ok('speed behind the wave', r.sets[r.sets.length - 1].v[3 * n], v, 0.03, ' m/s');
  },
  async beam() {
    const L = 0.1, h = 0.01, f = (1.8751 ** 2 / (2 * Math.PI * L * L)) * Math.sqrt((2e11 * h * h) / 12 / 7850), parts = [part('b', 'box', { x: L, y: h, z: h }, 's')], root = await faceAt(parts, 'b', [-1, 0, 0]), tip = await faceAt(parts, 'b', [1, 0, 0]), st = L ** 3 / (3 * 2e11 * (h ** 4 / 12));
    for (const [name, mesh, set, tol] of [['one brick thick', { size: 0.01 }, {}, 0.02], ['two bricks thick', { size: 0.005 }, {}, 0.02], ['eight-point bricks', { size: 0.005 }, { hexForm: 'full' }, 0.12], ['quadratic tets, two layers', { size: 0.005, order: 'quadratic', method: 'tet' }, {}, 0.05]]) {
      const r = await go([steel()], parts, mesh, { tEnd: 2 / f, nOut: 100, visc: 0, ...set }, [{ kind: 'fixed', scope: root }, { kind: 'force', scope: tip, mag: 1, dir: [0, 0, -1] }]);
      const x1 = Math.max(...Array.from({ length: r.mesh.nn }, (_, n) => r.mesh.X[3 * n])), n = nodeNear(r.mesh, [x1, 0, h / 2]), u = r.sets.map((s) => -s.u[3 * n + 2]), t = r.sets.map((s) => s.t), z = cross(t, u, Math.max(...u) / 2), on = u.filter((_, i) => t[i] >= z[0] && t[i] <= z[2]), mid = on.reduce((a, b) => a + b, 0) / on.length;   // over one whole period
      ok(`cantilever, ${name}, frequency`, (z.length - 1) / 2 / (z[z.length - 1] - z[0]), f, tol, ' Hz'); ok(`cantilever, ${name}, mean tip move over static`, mid / st, 1, tol + 0.01);
      ok('   energy balance', r.impact.balance, 0, 0.01);
    }
  },
  async spin() {
    const r = await go([steel()], [part('b', 'box', { x: 0.02, y: 0.01, z: 0.01 }, 's')], { size: 0.005 }, { tEnd: 2e-3, nOut: 4, visc: 0 }, [{ kind: 'initVel', scope: body('b'), mag: 0, w: 3000, axis: [0.3, 0.5, 1] }]);
    const s = r.sets[r.sets.length - 1], X = r.mesh.X, p = (n, u) => [0, 1, 2].map((i) => X[3 * n + i] + (u ? u[3 * n + i] : 0)), a = 0, b = r.mesh.nn - 1, V = TR.v3;
    ok('spinning block keeps its size', V.len(V.sub(p(a, s.u), p(b, s.u))) / V.len(V.sub(p(a), p(b))), 1, 1e-4); ok('   energy balance', r.impact.balance, 0, 1e-3);
  },
  async bars() {
    const L = 0.1, a = 0.01, r = await go([steel({ nu: 0 })], [part('a', 'box', { x: L, y: a, z: a }, 's'), part('b', 'box', { x: L, y: a, z: a }, 's', [L + 2e-5, 0, 0])], { size: 0.0025 }, { tEnd: 1.2e-4, nOut: 5, mu: 0 }, [{ kind: 'initVel', scope: body('a'), mag: 10, dir: [1, 0, 0] }]), p = r.impact.parts;
    ok('bar on bar: struck bar leaves at', p[1].v1[0], 10, 0.01, ' m/s'); ok('   momentum lost', (p[0].v1[0] + p[1].v1[0]) / 10 - 1, 0, 1e-6); ok('   force', p[0].peakForce, (Math.sqrt(2e11 * 7850) * 10 * a * a) / 2, 0.02, ' N'); ok('   energy balance', r.impact.balance, 0, 0.005);
  },
  async slide() {
    const r = await go([steel()], [part('floor', 'box', { x: 0.2, y: 0.06, z: 0.01 }, 's', [0, 0, -0.01], { stiffness: 'rigid' }), part('b', 'box', { x: 0.02, y: 0.02, z: 0.02 }, 's')], { size: 0.01 }, { tEnd: 2e-3, nOut: 5, mu: 0.3 }, [{ kind: 'fixed', scope: body('floor') }, { kind: 'initVel', scope: body('b'), mag: 2, dir: [1, 0, 0] }, { kind: 'accel', mag: 1000, dir: [0, 0, 1] }]), p = r.impact.parts[1];
    ok('sliding block slowed by friction', p.v0[0] - p.v1[0], 0.3 * 1000 * r.impact.tEnd, 0.01, ' m/s');
  },
  async drop() {
    const r = await go([mat('r', { E: 5e7, nu: 0.45, rho: 1100 })], [part('ball', 'sphere', { r: 0.02 }, 'r', [0, 0, 0.0201])], { size: 0.005, method: 'tet' }, { tEnd: 4e-3, nOut: 10, v0: [0, 0, -5] }, [{ kind: 'rigidWall', p: [0, 0, 0], dir: [0, 0, 1], mu: 0.3 }, { kind: 'gravity' }]), p = r.impact.parts[0];
    ok('dropped ball rebounds at', p.v1[2], 5, 0.05, ' m/s'); ok('   floor impulse against momentum change', r.impact.walls[0].impulse, p.mass * (p.v1[2] + 5 + TR.g0 * r.impact.tEnd), 0.005, ' N s'); ok('   energy balance', r.impact.balance, 0, 0.01);
  },
  async taylor() { // copper cylinder 32.4 x 6.4 mm at 227 m/s: published 21.4-21.5 mm long, 7.0-7.2 mm mushroom radius
    const cu = mat('cu', { rho: 8930, E: 1.17e11, nu: 0.35, Sy: 4e8, plastic: 'bilinear', Et: 1e8 });
    for (const [name, method, size] of [['bricks', 'hex', 0.001], ['tets', 'tet', 0.001]]) {
      const r = await go([cu], [part('bar', 'cyl', { r: 0.0032, h: 0.0324 }, 'cu')], { size, method }, { tEnd: 8e-5, nOut: 8, v0: [0, 0, -227] }, [{ kind: 'rigidWall', p: [0, 0, 0], dir: [0, 0, 1], mu: 0 }]), u = r.sets[r.sets.length - 1].u, X = r.mesh.X; let lo = 1, hi = -1, R = 0;
      for (let n = 0; n < r.mesh.nn; n++) { const z = X[3 * n + 2] + u[3 * n + 2]; lo = Math.min(lo, z); hi = Math.max(hi, z); R = Math.max(R, Math.hypot(X[3 * n] + u[3 * n], X[3 * n + 1] + u[3 * n + 1])); }
      ok(`Taylor bar, ${name}, length`, (hi - lo) * 1e3, 21.45, 0.015, ' mm'); ok(`Taylor bar, ${name}, foot radius`, R * 1e3, 7.1, 0.06, ' mm'); ok('   energy balance', r.impact.balance, 0, 0.01);
    }
  },
  async shells() {
    const a = 0.1, b = 0.02, t = 0.002, st = (a ** 3 * 12) / (3 * 2e11 * b * t ** 3), f = (1.8751 ** 2 / (2 * Math.PI * a * a)) * Math.sqrt((2e11 * t * t) / 12 / 7850), parts = [part('s', 'sheet', { x: a, y: b, r: 0 }, 's', [0, 0, 0], { thick: t })];
    const g = (await TR.geom.build(Object.assign(S.newDoc('t'), { parts }), {})).parts[0], e = [...g.edges].sort((p, q) => (p.P[0] + p.P[p.P.length - 3]) - (q.P[0] + q.P[q.P.length - 3])), ed = (q) => ({ kind: 'edge', items: [['s', q.id]] }), x1 = g.bbox[3];
    const r = await go([steel({ nu: 0 })], parts, { size: 0.005 }, { tEnd: 2 / f, nOut: 100, visc: 0 }, [{ kind: 'fixed', scope: ed(e[0]) }, { kind: 'force', scope: ed(e[e.length - 1]), mag: 1, dir: [0, 0, -1] }]);
    const n = nodeNear(r.mesh, [x1, (g.bbox[1] + g.bbox[4]) / 2, 0]), u = r.sets.map((s) => -s.u[3 * n + 2]), T = r.sets.map((s) => s.t), z = cross(T, u, Math.max(...u) / 2), on = u.filter((_, i) => T[i] >= z[0] && T[i] <= z[2]);
    ok('shell cantilever, frequency', (z.length - 1) / 2 / (z[z.length - 1] - z[0]), f, 0.02, ' Hz'); ok('shell cantilever, mean tip move over static', on.reduce((p, q) => p + q, 0) / on.length / st, 1, 0.02); ok('   energy balance', r.impact.balance, 0, 0.01);
  },
  async tube() { // 50 mm square tube, 1.5 mm wall: mean crush force 52.22 M0 (c/t)^(1/3), Wierzbicki & Abramowicz 1983
    const c = 0.05, H = 0.15, t = 0.0015, k = 10, nz = 30, X = [], conn = [], nr = 4 * k, sy = 2.5e8, flow = 2.9e8;
    for (let j = 0; j <= nz; j++) for (let i = 0; i < nr; i++) { const s = Math.floor(i / k), q = (i % k) / k - 0.5, z = (H * j) / nz, w = j === nz - 3 ? Math.sin(Math.PI * (q + 0.5)) * 4e-4 * (s % 2 ? 1 : -1) : 0, r = c / 2 + w; X.push(...[[q * c, -r], [r, q * c], [-q * c, r], [-r, -q * c]][s], z); }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nr; i++) { const a = j * nr + i, b = j * nr + ((i + 1) % nr); conn.push(a, b, b + nr, a + nr); }
    const d = S.newDoc('t'); d.materials = [steel({ E: 2.07e11, Sy: sy, plastic: 'bilinear', Et: 5e8 })]; d.parts = [S.newPart('surface', { type: 'mesh' }, { id: 't', name: 'Tube', mat: 's', thick: t })];
    const m = { nn: X.length / 3, X: Float64Array.from(X), blocks: [{ type: 'shl4', part: 't', ne: conn.length / 4, conn: Int32Array.from(conn), e0: 0 }], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, stats: {}, warnings: [] };
    const run = S.newAnalysis('explicit'); Object.assign(run.set, { tEnd: 0.005, nOut: 20, mu: 0.2 }); run.loads = [S.newLoad('rigidWall', { p: [0, 0, -1e-6], dir: [0, 0, 1], mu: 0.4 }), S.newLoad('rigidWall', { p: [0, 0, H + 1e-6], dir: [0, 0, -1], mu: 0.4, motion: 'speed', v: 18 })]; d.analyses = [run];
    const r = await TR.solvers.explicit(d, null, m, run, TR.testCtx()), last = r.sets[r.sets.length - 1].u; let folds = 0, prev = 0;
    for (let j = 1; j < nz; j++) { const w = -last[3 * (j * nr + k / 2) + 1]; if (Math.abs(w) > 2e-3) { if (prev && Math.sign(w) !== prev) folds++; prev = Math.sign(w); } }
    ok('crushed square tube, mean force', r.impact.walls[1].mean / 1e3, (52.22 * ((flow * t * t) / 4) * Math.cbrt(c / t)) / 1e3, 0.25, ' kN'); ok('   folds in and out at least twice', folds >= 2 ? 1 : 0, 1, 0); ok('   energy balance', r.impact.balance, 0, 0.03);
    console.log(`     peak ${(Math.abs(r.impact.walls[1].peak) / 1e3).toFixed(0)} kN, ${folds + 1} half folds, ${r.stats.steps} steps, ${r.stats.time.toFixed(0)} s, plastic strain ${r.impact.parts[0].maxPlastic.toFixed(2)}`);
  },
  async plate() {
    const parts = [part('plate', 'box', { x: 0.05, y: 0.05, z: 0.004 }, 'im-al6061'), part('ball', 'sphere', { r: 0.005 }, 'im-4340', [0, 0, 0.0095])], rim = { kind: 'face', items: [] };
    for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]]) rim.items.push(...(await faceAt(parts, 'plate', d)).items);
    const r = await go([lib('im-al6061'), lib('im-4340')], parts, { size: 0.0016 }, { tEnd: 5e-5, nOut: 8 }, [{ kind: 'fixed', scope: rim }, { kind: 'initVel', scope: body('ball'), mag: 600, dir: [0, 0, -1] }]), p = r.impact.parts;
    const out = -p[1].v1[2]; ok('plate is pierced: removed elements', p[0].removed > 10 ? 1 : 0, 1, 0); console.log(`     ball leaves at ${out.toFixed(0)} of 600 m/s`); ok('   ball slows but gets through', out > 200 && out < 590 ? 1 : 0, 1, 0); ok('   energy balance', r.impact.balance, 0, 0.03);
  }
};
(async () => { const t0 = Date.now(); for (const k in T) if (!only || only.split(',').includes(k)) try { await T[k](); } catch (e) { bad++; console.log(`FAIL ${k}: ${e.message} ${e.hint || (e.stack || '').split('\n')[1]}`); } console.log(`${bad ? bad + ' failed' : 'all passed'}, ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); })();
