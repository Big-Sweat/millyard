/* Mesher: every built-in shape at coarse and default size, five hard cases with tetrahedra, then sizing, picking and refinement.
   Checked for each mesh: volume and area against the true shape, no inside-out element, every inner face shared by exactly two
   elements, skin facets = open faces, all faces, edges and corners present. */
const TR = require('./load'), S = TR.schema, v3 = TR.v3; let bad = 0, n = 0;
const ok = (c, t) => { n++; if (!c) bad++; console.log((c ? 'ok   ' : 'FAIL ') + t); };
const part = (shape, p, over) => { const d = S.newDoc('t'); d.parts.push(S.newPart(S.shape[shape].kind, { type: 'shape', shape, p: Object.assign(S.defaults(S.shape[shape]), p || {}) }, Object.assign({ id: 'a' }, over))); return d; };
const NP = { tri3: 3, tri6: 6, quad4: 4, quad8: 8 }, CUT = { tri3: [0, 1, 2], tri6: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], quad4: [0, 1, 2, 0, 2, 3], quad8: [0, 4, 7, 4, 1, 5, 5, 2, 6, 6, 3, 7, 4, 5, 6, 4, 6, 7] };
function check(m, g) {
  const X = m.X, P = (i) => [X[3 * i], X[3 * i + 1], X[3 * i + 2]], why = new Set(), open = new Set(); let A = 0, V = 0, inv = 0, dmin = 180, low = 0, tets = 0;
  for (const f of g.faces) { const F = m.facets[g.id + ':' + f.id]; if (!F) { why.add('no face ' + f.id); continue; } for (const G of F.list) for (let i = 0; i < G.n; i++) { const k = NP[G.type], c = G.conn.subarray(i * k, i * k + k); for (let q = 0; q < CUT[G.type].length; q += 3) { const [a, b, d] = [0, 1, 2].map((z) => P(c[CUT[G.type][q + z]])), w = v3.cross(v3.sub(b, a), v3.sub(d, a)); A += v3.len(w) / 2; V += v3.dot(v3.sub(a, g.c), w) / 6; } open.add(Array.from(c.subarray(0, k > 4 ? k / 2 : k)).sort((a, b) => a - b).join()); } }
  for (const e of g.edges) if (!m.lines[g.id + ':' + e.id]) why.add('no edge ' + e.id); for (const v of g.verts) if (m.points[g.id + ':' + v.id] === undefined) why.add('no corner ' + v.id);
  if (g.kind === 'solid') {
    const seen = new Map();
    for (const b of m.blocks) { const E = TR.ET[b.type]; for (let e = 0; e < b.ne; e++) { const o = e * E.npe; for (const f of E.faces) { const c = f.slice(0, f.length > 4 ? f.length / 2 : f.length).map((q) => b.conn[o + q]).sort((x, y) => x - y).join(); seen.set(c, (seen.get(c) || 0) + 1); } if (E.nc === 4) { const a = [0, 1, 2, 3].map((q) => b.conn[o + q]), d = TR.mtet.dihedral(X, ...a)[0]; tets++; dmin = Math.min(dmin, d); if (d < 5) low++; if (!(b.type === 'tet10' ? TR.mtet.jac10(X, b.conn, o) > 0 : TR.mtet.volLen(X, ...a) > 0)) inv++; } else if (!(TR.mesh.elemQ(b.type, X, b.conn, o) > 0)) inv++; } }
    let one = 0; for (const [k, c] of seen) { if (c > 2) why.add('face used ' + c + ' times'); if (c === 1) { one++; if (!open.has(k)) why.add('hole in the skin'); } } if (one !== open.size) why.add('skin mismatch'); if (inv) why.add(inv + ' inside out');
  }
  return { A: A / (g.area || 1), V: g.kind === 'solid' ? V / g.vol : 1, why: [...why], dmin: tets ? dmin : null, low };
}
async function row(name, d, tol, dihedral) {
  const g = (await TR.geom.build(d, {})).parts[0], t = process.cpuUsage().user, geom = { parts: [g] }; let m; try { m = await TR.mesh.build(d, geom); } catch (e) { ok(false, name + ' ' + e.message); return null; }
  const c = check(m, g), s = m.stats, good = !c.why.length && (g.kind === 'line' || (Math.abs(c.V - 1) < tol && Math.abs(c.A - 1) < tol)) && s.qmin > 0 && (!dihedral || c.dmin > dihedral);
  ok(good, [name.padEnd(20), String(s.nn).padStart(6) + ' nodes', Object.entries(s.types).map((q) => q.join(':')).join(' ').padEnd(22), 'q ' + s.qmin.toFixed(2) + '/' + s.qavg.toFixed(2), 'V ' + c.V.toFixed(4), 'A ' + c.A.toFixed(4), c.dmin == null ? '' : 'angle ' + c.dmin.toFixed(1) + (c.low ? ' (' + c.low + ' under 5)' : ''), ((process.cpuUsage().user - t) / 1e6).toFixed(2) + ' s', c.why.slice(0, 3).join('; ')].join('  '));
  return { m, g, geom, d };
}
(async () => {
  for (const k in S.shape) for (const f of [3, 0]) { const d = part(k); if (f) d.mesh.size = f * TR.mesh.autoSize((await TR.geom.build(d, {})).parts[0]); await row(k + (f ? ' coarse' : ''), d, f ? 0.04 : 0.01); }
  const tri = (a) => [[0, 0], [0.1, 0], [0.1, 0.1 * Math.tan(a)]], grid = []; for (let i = 0; i < 36; i++) grid.push([0.01 + 0.016 * (i % 6), 0.01 + 0.016 * Math.floor(i / 6), 0.005]);
  const hard = { 'thin tube': ['tube', { ro: 0.02, ri: 0.0196 }, 0], 'thin plate': ['plateHole', { z: 0.001 }, 5], 'sharp 15 degrees': ['extrude', { pts: tri(Math.PI / 12), h: 0.05 }, 10], '36 holes': ['extrude', { pts: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], holes: grid }, 10], 'tiny fillet': ['bracket', { rf: 0.0003 }, 10] };
  for (const k in hard) { const d = part(hard[k][0], hard[k][1]); d.mesh.method = 'tet'; await row(k + ', tet', d, 0.01, hard[k][2]); }
  /* turned in space, linear, 2D */
  let d = part('plateHole', {}, { place: { t: [0.1, 0.2, 0.3], r: [0.3, 0.7, 1.1] } }); d.mesh.order = 'linear'; await row('turned, linear', d, 0.01);
  d = part('sheet', { r: 0.02 }, { flat: 'pstress' }); let r = await row('2D sheet with hole', d, 0.01); ok(r && r.m.blocks.every((b) => b.flat === 'pstress' && /quad8|tri6/.test(b.type)), '2D blocks carry their behaviour');
  /* sizing and picking */
  d = part('box'); d.mesh.method = 'tet'; d.mesh.locals.push(S.newMeshLocal('size', { scope: { kind: 'edge', items: [['a', 4]] }, how: 'div', div: 17 })); d.named.push({ id: 'n', name: 'end', scope: { kind: 'face', items: [['a', 1]] } }); r = await row('17 divisions, tet', d, 1e-6);
  if (r) {
    ok(r.m.lines['a:4'].n === 17, 'edge has 17 divisions: ' + r.m.lines['a:4'].n);
    const p = TR.mesh.pick(d, r.geom, r.m, { kind: 'named', id: 'n' }), all = TR.mesh.pick(d, r.geom, r.m, { kind: 'all' }), e = TR.mesh.pick(d, r.geom, r.m, { kind: 'edge', items: [['a', 4]] });
    ok(p.nodes.length > 8 && p.nodes.every((i, k) => Math.abs(r.m.X[3 * i] - 0.1) < 1e-12 && (!k || i > p.nodes[k - 1])) && p.elems === null, 'named face picks ' + p.nodes.length + ' sorted nodes on x = 0.1');
    ok(all.nodes.length === r.m.nn && all.elems.length === r.m.stats.ne, 'everything picks all nodes and elements'); ok(e.nodes.length === 35 && e.lines[0].npl === 3, 'edge picks its 35 nodes');
    const err = new Float64Array(r.m.stats.ne); const b = r.m.blocks[0]; for (let i = 0; i < b.ne; i++) err[i] = r.m.X[3 * b.conn[10 * i]] < 0.02 ? 1 : 1e-3; const m2 = await TR.mesh.refineByError(d, r.geom, r.m, err, 0.2), near = (m) => { let c = 0; for (let i = 0; i < m.nn; i++) if (m.X[3 * i] < 0.02) c++; return c / m.nn; }; ok(near(m2) > 1.5 * near(r.m) && !check(m2, r.g).why.length, 'refinement follows the error: ' + near(r.m).toFixed(2) + ' -> ' + near(m2).toFixed(2) + ' of the nodes');
  }
  console.log(n - bad + ' of ' + n + ' passed'); process.exit(bad ? 1 : 0);
})();
