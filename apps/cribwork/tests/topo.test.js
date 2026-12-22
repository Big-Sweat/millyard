/* Topology optimization: layout, volume, symmetry, load cases and the closed surface. Run: node tests/topo.test.js */
const TR = require('./load'), M = require('./samples'), S = TR.schema;
let bad = 0; const is = (name, c, more) => { if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + name + (more !== undefined ? ': ' + more : '')); };
const face = (p, ...i) => ({ kind: 'face', items: i.map((q) => [p, q]) }), L = (k, o) => S.newLoad(k, o);
const centres = (m) => { const b = m.blocks[0], E = TR.ET[b.type]; return Array.from({ length: b.ne }, (_, e) => [0, 1, 2].map((d) => { let s = 0; for (let i = 0; i < E.nc; i++) s += m.X[3 * b.conn[e * E.npe + i] + d] / E.nc; return s; })); };
const run = (m, loads, set) => { const d = M.doc(['p']), a = S.newAnalysis('topo'); Object.assign(a.set, set); a.loads = loads; d.analyses = [a]; return TR.solvers.topo(d, null, m, a, TR.testCtx()); };
/* strip a face to the facets whose centre passes a test, as a new face id */
const sub = (m, from, id, test) => { const f = m.facets['p:' + from], out = { type: f.type, list: f.list.map((g) => { const k = TR.facetType(true, g.conn.length / g.n) && g.conn.length / g.n, on = []; for (let e = 0; e < g.n; e++) { const c = [0, 1, 2].map((d) => { let s = 0; for (let i = 0; i < k; i++) s += m.X[3 * g.conn[e * k + i] + d] / k; return s; }); if (test(c)) on.push(e); } return { type: g.type, n: on.length, conn: Int32Array.from(on.flatMap((e) => Array.from(g.conn.subarray(e * k, e * k + k)))), elem: Int32Array.from(on, (e) => g.elem[e]), side: Uint8Array.from(on, (e) => g.side[e]) }; }) }; m.facets['p:' + id] = out; };

(async () => {
  { // surface of a known field
    const m = M.box('p', 'tet4', [20, 20, 20], [1, 1, 1]), s = TR.topo.surface(m, Float64Array.from(centres(m), (c) => (Math.hypot(c[0] - 0.5, c[1] - 0.5, c[2] - 0.5) < 0.35 ? 1 : 0)), 0.5), V = (4 / 3) * Math.PI * 0.35 ** 3;
    is('ball: closed surface with the right volume', s.closed && Math.abs(s.vol / V - 1) < 0.04, s.vol.toFixed(4) + ' against ' + V.toFixed(4)); is('ball: smooth (area near the sphere)', Math.abs(s.area / (4 * Math.PI * 0.35 ** 2) - 1) < 0.04, s.area.toFixed(3));
    const h = TR.topo.surface(m, new Float64Array(m.blocks[0].ne).fill(1), 0.5); is('full block comes back whole', h.closed && Math.abs(h.vol - 1) < 1e-9);
  }
  { // short cantilever, load at the middle of the free end: symmetric two-bar truss with a hollow middle
    const m = M.box('p', 'hex8', [32, 20, 2], [0.16, 0.1, 0.01]); sub(m, 1, 10, (c) => Math.abs(c[1] - 0.05) < 0.006); const C = centres(m);
    const r = await run(m, [L('fixed', { scope: face('p', 0) }), L('force', { scope: face('p', 10), by: 'comp', x: 0, y: -1000, z: 0 })], { keep: 0.35, iters: 60, exclude: 'none' }), d = r.dens;
    is('cantilever: volume met', Math.abs(r.stats.volume - 0.35) < 0.01, r.stats.volume.toFixed(4)); is('cantilever: nearly black and white', r.stats.grey < 0.12, (100 * r.stats.grey).toFixed(1) + '% grey, ' + r.stats.iters + ' rounds, ' + r.stats.time.toFixed(1) + ' s');
    const v0 = (0.35 ** -3); is('cantilever: far stiffer than spreading the material evenly', r.stats.compliance / r.stats.full < 0.12 * v0 && r.stats.compliance > r.stats.full, (r.stats.compliance / r.stats.full).toFixed(2) + ' times the full part, even spread ' + v0.toFixed(1));
    const mean = (t) => { let s = 0, n = 0; C.forEach((c, e) => { if (t(c)) { s += d[e]; n++; } }); return s / n; }; is('cantilever: chords full, middle at the wall empty', mean((c) => c[0] < 0.02 && (c[1] < 0.01 || c[1] > 0.09)) > 0.8 && mean((c) => c[0] < 0.03 && Math.abs(c[1] - 0.05) < 0.012) < 0.2);
    let e = 0; const at = new Map(C.map((c, i) => [c.map((v) => Math.round(v * 1e5)).join(), i])); C.forEach((c, i) => { e = Math.max(e, Math.abs(d[i] - d[at.get([c[0], 0.1 - c[1], c[2]].map((v) => Math.round(v * 1e5)).join())])); }); is('cantilever: mirror image about the middle', e < 0.02, e.toExponential(2));
    const s = TR.topo.surface(m, d, 0.5); is('cantilever: closed surface in one piece', s.closed && s.pieces === 1, 'volume ' + (s.vol / 1.6e-4).toFixed(3) + ' of the block');
    is('compliance falls over the run', r.curve.compliance[r.curve.compliance.length - 1][1] < 0.3 * r.curve.compliance[0][1], r.curve.compliance[0][1].toFixed(1) + ' to ' + r.curve.compliance[r.curve.compliance.length - 1][1].toFixed(2));
  }
  { // off-centre load with a symmetry plane, tets, loads and supports kept solid
    const m = M.box('p', 'tet4', [16, 10, 3], [0.16, 0.1, 0.03]); sub(m, 1, 10, (c) => c[1] < 0.02); const C = centres(m), r = await run(m, [L('fixed', { scope: face('p', 0) }), L('force', { scope: face('p', 10), by: 'comp', x: 0, y: -1000, z: 0 })], { keep: 0.4, iters: 30, exclude: 'bc', sym: 'y' });
    let a = 0, b = 0; C.forEach((c, e) => { if (c[1] < 0.05) a += r.dens[e]; else b += r.dens[e]; }); is('symmetry plane: both halves carry the same', Math.abs(a - b) < 0.05 * (a + b), a.toFixed(1) + ' and ' + b.toFixed(1)); is('loads and supports kept solid', C.every((c, e) => c[0] > 0.003 || r.dens[e] === 1)); is('tets: volume met', Math.abs(r.stats.volume - 0.4) < 0.015, r.stats.volume.toFixed(4));
  }
  { // two loads as separate cases must brace both ways; together they cancel sideways
    const m = M.box('p', 'hex8', [20, 12, 2], [0.1, 0.06, 0.01]); sub(m, 1, 10, (c) => c[1] < 0.01); sub(m, 1, 11, (c) => c[1] > 0.05); const ld = () => [L('fixed', { scope: face('p', 0) }), L('force', { scope: face('p', 10), by: 'comp', x: 0, y: 1000, z: 0 }), L('force', { scope: face('p', 11), by: 'comp', x: 0, y: -1000, z: 0 })];
    const one = await run(m, ld(), { keep: 0.4, iters: 25, exclude: 'none' }), two = await run(m, ld(), { keep: 0.4, iters: 25, exclude: 'none', cases: 'separate' }); is('separate load cases reach the wall, opposing loads together don’t need to', two.stats.compliance > 3 * one.stats.compliance && two.log.some((s) => /2 load cases/.test(s)), 'compliance ' + one.stats.compliance.toExponential(2) + ' and ' + two.stats.compliance.toExponential(2));
  }
  let msg = ''; try { await run(M.box('p', 'hex8', [4, 2, 2], [0.1, 0.02, 0.02]), [L('fixed', { scope: face('p', 0) })], {}); } catch (e) { msg = e.plain ? e.message : String(e); } is('no load is explained', /no load/.test(msg), msg);
  console.log(bad ? bad + ' FAILED' : 'all ok'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + (e.stack || e)); process.exit(1); });
