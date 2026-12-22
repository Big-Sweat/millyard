/* Small hand-made meshes so solver work can start before the mesher lands. All follow the Mesh contract. */
const TR = require('./load');
/* structured box mesh, faces: 0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z. type: hex8 hex20 tet4 tet10 wedge6 */
exports.box = function (part, type, [nx, ny, nz], [lx, ly, lz], o = [0, 0, 0], n0 = 0) {
  const quad = TR.ET[type].order === 2, base = { hex8: 'hex8', hex20: 'hex8', tet4: 'tet4', tet10: 'tet4', wedge6: 'wedge6', wedge15: 'wedge6' }[type];
  const P = [], id = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k);
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) P.push(o[0] + (lx * i) / nx, o[1] + (ly * j) / ny, o[2] + (lz * k) / nz);
  const el = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const h = [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k), id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1)];
    if (base === 'hex8') el.push(h);
    else if (base === 'wedge6') el.push([h[0], h[1], h[2], h[4], h[5], h[6]], [h[0], h[2], h[3], h[4], h[6], h[7]]);
    else for (const t of [[0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6], [0, 5, 1, 6]]) el.push(t.map((q) => h[q]));
  }
  const E = TR.ET[type], mid = new Map(), conn = [];
  for (const c of el) {
    conn.push(...c);
    if (quad) for (const [a, b] of E.edges) {
      const p = Math.min(c[a], c[b]), q = Math.max(c[a], c[b]), key = p * 1e7 + q;
      let m = mid.get(key);
      if (m === undefined) { m = P.length / 3; mid.set(key, m); P.push((P[3 * p] + P[3 * q]) / 2, (P[3 * p + 1] + P[3 * q + 1]) / 2, (P[3 * p + 2] + P[3 * q + 2]) / 2); }
      conn.push(m);
    }
  }
  const nn = P.length / 3, ne = el.length, npe = E.npe, tol = 1e-9 * (lx + ly + lz), facets = {};
  const tests = [(i) => P[3 * i] < o[0] + tol, (i) => P[3 * i] > o[0] + lx - tol, (i) => P[3 * i + 1] < o[1] + tol, (i) => P[3 * i + 1] > o[1] + ly - tol, (i) => P[3 * i + 2] < o[2] + tol, (i) => P[3 * i + 2] > o[2] + lz - tol];
  for (let f = 0; f < 6; f++) {
    const by = {};
    for (let e = 0; e < ne; e++) E.faces.forEach((fc, s) => { const ns = fc.map((q) => conn[e * npe + q]); if (ns.every(tests[f])) { const t = TR.facetType(true, ns.length), g = (by[t] = by[t] || { type: t, conn: [], elem: [], side: [] }); g.conn.push(...ns.map((q) => q + n0)); g.elem.push(e); g.side.push(s); } });
    const list = Object.values(by).map((g) => ({ type: g.type, n: g.elem.length, conn: Int32Array.from(g.conn), elem: Int32Array.from(g.elem), side: Uint8Array.from(g.side) }));
    facets[part + ':' + f] = { type: list.length === 1 ? list[0].type : 'mixed', list };
  }
  return { nn, X: Float64Array.from(P), blocks: [{ type, part, ne, conn: Int32Array.from(conn), e0: 0 }], facets, lines: {}, points: {}, partNodes: { [part]: Int32Array.from({ length: nn }, (_, i) => i) }, h: { [part]: Math.max(lx / nx, ly / ny, lz / nz) }, stats: { nn, ne }, warnings: [] };
};
/* put several one-part meshes together (nodes stay separate) */
exports.join = function (ms) {
  const out = { nn: 0, X: null, blocks: [], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, stats: {}, warnings: [] };
  let e0 = 0; const X = [];
  for (const m of ms) {
    const s = out.nn; X.push(...m.X);
    for (const b of m.blocks) { out.blocks.push({ ...b, e0, conn: b.conn.map((q) => q + s) }); }
    for (const k in m.facets) out.facets[k] = { type: m.facets[k].type, list: m.facets[k].list.map((g) => ({ ...g, conn: g.conn.map((q) => q + s), elem: g.elem.map((q) => q + e0) })) };
    for (const k in m.partNodes) out.partNodes[k] = m.partNodes[k].map((q) => q + s);
    Object.assign(out.h, m.h); for (const b of m.blocks) e0 += b.ne; out.nn += m.nn;
  }
  out.X = Float64Array.from(X); out.stats = { nn: out.nn, ne: e0 }; return out;
};
/* a document with one part of a given material, ready for loads */
exports.doc = function (parts, mats) {
  const S = TR.schema, d = S.newDoc('test');
  d.materials = mats || d.materials;
  d.parts = parts.map((id, i) => S.newPart('solid', { type: 'mesh' }, { id, mat: d.materials[Math.min(i, d.materials.length - 1)].id }));
  return d;
};
/* mesh.pick stand-in until js/mesh.js exists */
exports.pick = function (doc, geom, mesh, scope) {
  if (scope && scope.kind === 'named') scope = doc.named.find((n) => n.id === scope.id).scope;
  const nodes = new Set(), facets = [], lines = [], parts = []; let elems = null;
  const all = !scope || scope.kind === 'all';
  if (all || scope.kind === 'body') { elems = []; for (const b of mesh.blocks) if (all || scope.items.some((i) => i[0] === b.part)) { parts.push(b.part); for (let e = 0; e < b.ne; e++) elems.push(b.e0 + e); b.conn.forEach((q) => nodes.add(q)); } elems = Int32Array.from(elems); }
  else for (const [p, i] of scope.items) { parts.push(p); const k = p + ':' + i; if (scope.kind === 'face') for (const g of mesh.facets[k].list) { facets.push(g); g.conn.forEach((q) => nodes.add(q)); } if (scope.kind === 'edge') { const l = mesh.lines[k]; lines.push(l); l.conn.forEach((q) => nodes.add(q)); } if (scope.kind === 'vertex') nodes.add(mesh.points[k]); }
  return { nodes: Int32Array.from(nodes).sort(), facets, lines, elems, parts: [...new Set(parts)] };
};
if (!TR.mesh) TR.mesh = { pick: exports.pick };
