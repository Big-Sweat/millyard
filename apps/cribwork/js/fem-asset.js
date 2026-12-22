/* Raw finite element meshes as geometry: finds the skin of a mesh, splits it into faces, edges and corners, and joins such
   meshes into the mesh of a project. Used by the Abaqus, Nastran, Gmsh and VTK readers in io.js and by the deck readers.

   TR.femAsset(name, bodies, {shared}) -> { asset, sets }      raw nodes and elements -> an asset for parts of type 'mesh'
        bodies: [{ name, X:[3nn], blocks:[{type, conn}], ids?, nodeSets?:[{name, nodes, kind?:'auto'|'vertex'}], facetSets?:[{name, list:[[elem, side]]}] }]
        asset = { kind:'mesh', name, shared, bodies:[GPart with .fem] }        sets: [{ name, body, kind:'face'|'edge'|'vertex'|'body', ids }]
        fem = { nn, X, blocks:[{type, ne, conn, e0}], facets:{faceId:[{type, n, conn, elem, side}]}, lines:{edgeId:{npl, n, conn}}, points:{vertId:node}, ids, shared }
   TR.femMerge(doc, gparts) -> mesh pieces of the placed parts that carry a .fem, ready to join a mesh; bodies of one shared asset keep common nodes. */
(function () {
  'use strict';
  const TR = globalThis.TR, v3 = TR.v3;
  const SPLIT = { tri3: [0, 1, 2], tri6: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], quad4: [0, 1, 2, 0, 2, 3], quad8: [0, 4, 7, 4, 1, 5, 5, 2, 6, 6, 3, 7, 4, 5, 6, 4, 6, 7] };
  const SHELLOF = { tri3: 'tri3', quad4: 'quad4', tri6: 'tri6', quad8: 'quad8', shl3: 'tri3', shl4: 'quad4' };
  const at = (X, i) => [X[3 * i], X[3 * i + 1], X[3 * i + 2]];

  TR.femAsset = function (name, bodies, o) {
    const shared = o && o.shared ? name : null, sets = [];
    const out = bodies.map((b, bi) => femBody(b, bi, sets, shared));
    return { asset: { kind: 'mesh', name, shared: !!shared, bodies: out }, sets };
  };
  function femBody(b, bi, sets, shared) {
    const X = Float64Array.from(b.X), nn = X.length / 3; let e0 = 0;
    const blocks = b.blocks.filter((q) => q.conn.length).map((q) => { const E = TR.ET[q.type], r = { type: q.type, ne: q.conn.length / E.npe, conn: Int32Array.from(q.conn), e0 }; e0 += r.ne; return r; });
    const dim = blocks.length ? TR.ET[blocks[0].type].dim : 0, fem = { nn, X, blocks, facets: {}, lines: {}, points: {}, ids: b.ids ? Int32Array.from(b.ids) : null, shared };
    const g = dim === 1 ? lineBody(b, bi, fem, sets) : skinBody(b, bi, fem, sets, dim);
    g.name = b.name || 'Body ' + (bi + 1); g.fem = fem;
    return g;
  }
  function skinBody(b, bi, fem, sets, dim) {
    const { X, blocks } = fem, F = []; // facets: {t, n:[nodes], e, s}
    if (dim === 3) {
      const seen = new Map();
      for (const q of blocks) { const E = TR.ET[q.type]; for (let e = 0; e < q.ne; e++) for (let s = 0; s < E.faces.length; s++) { const fc = E.faces[s], ns = fc.map((k) => q.conn[e * E.npe + k]), nc = TR.ET[q.type].order === 2 ? fc.length / 2 : fc.length, key = ns.slice(0, nc).sort((x, y) => x - y).join(); if (seen.has(key)) seen.set(key, null); else seen.set(key, { t: TR.facetType(true, fc.length), n: ns, nc, e: q.e0 + e, s }); } }
      for (const f of seen.values()) if (f) F.push(f);
    } else for (const q of blocks) { const E = TR.ET[q.type]; for (let e = 0; e < q.ne; e++) F.push({ t: SHELLOF[q.type], n: Array.from(q.conn.subarray(e * E.npe, (e + 1) * E.npe)), nc: E.nc, e: q.e0 + e, s: 0 }); }
    /* which sets are made of whole facets; those borders have to become face borders */
    const mark = F.map(() => ''), byNode = new Map(); F.forEach((f, i) => f.n.forEach((k) => { let l = byNode.get(k); if (!l) byNode.set(k, (l = [])); l.push(i); }));
    const plan = [];
    const facetAt = new Map(F.map((f, i) => [f.e + ':' + f.s, i]));
    for (const s of b.facetSets || []) { const list = s.list.map((p) => facetAt.get(p[0] + ':' + (dim === 3 ? p[1] : 0))).filter((i) => i != null); plan.push({ s, kind: 'face', list }); }
    const rim = new Map(); // border segments of a sheet: 'a,b' -> [corners.., mid]
    if (dim === 2) F.forEach((f) => { const n = f.nc; for (let i = 0; i < n; i++) { const a = f.n[i], c = f.n[(i + 1) % n], key = a < c ? a + ',' + c : c + ',' + a; if (rim.has(key)) rim.set(key, null); else rim.set(key, f.n.length > n ? [a, c, f.n[n + i]] : [a, c]); } });
    for (const s of b.nodeSets || []) {
      const N = new Set(s.nodes); if (!N.size) continue;
      if (s.kind === 'vertex') { plan.push({ s, kind: 'vertex', nodes: [...N] }); continue; }
      const cover = (l) => { const c = new Set(); for (const q of l) for (const k of q) c.add(k); return c.size === N.size; };
      if (dim === 2) { const l = [...rim.values()].filter((q) => q && q.every((k) => N.has(k))); if (l.length && cover(l)) { plan.push({ s, kind: 'edge', segs: l }); continue; } }
      const cand = new Set(); for (const k of N) for (const i of byNode.get(k) || []) if (!cand.has(i) && F[i].n.every((q) => N.has(q))) cand.add(i);
      if (cand.size && cover([...cand].map((i) => F[i].n))) plan.push({ s, kind: N.size === X.length / 3 && dim === 2 ? 'body' : 'face', list: [...cand] }); else plan.push({ s, kind: 'vertex', nodes: [...N] });
    }
    plan.forEach((p, i) => { if (p.kind === 'face') for (const k of p.list) mark[k] += i + ';'; });
    /* render points: only nodes on the skin */
    const vOf = new Map(), back = [], T = [], cell = [];
    F.forEach((f, i) => { const sp = SPLIT[f.t]; for (const k of sp) { const n = f.n[k]; let v = vOf.get(n); if (v === undefined) { v = back.length; vOf.set(n, v); back.push(n); } T.push(v); } for (let k = 0; k < sp.length; k += 3) cell.push(i); });
    const V = new Float64Array(3 * back.length); back.forEach((n, i) => { V[3 * i] = X[3 * n]; V[3 * i + 1] = X[3 * n + 1]; V[3 * i + 2] = X[3 * n + 2]; });
    const Tu = Uint32Array.from(T), seg = TR.geom.segment(V, Tu, { group: Int32Array.from(cell) });
    /* one facet belongs to one face, and set borders split faces further */
    const faceKey = new Map(), TF = new Int32Array(cell.length), faceOf = new Int32Array(F.length), fits = []; let first = 0;
    for (let i = 0; i < F.length; i++) { const nt = SPLIT[F[i].t].length / 3, key = seg.TF[first] + '|' + mark[i]; let id = faceKey.get(key); if (id === undefined) { id = faceKey.size; faceKey.set(key, id); fits.push(seg.fits[seg.TF[first]] ? Object.assign({}, seg.fits[seg.TF[first]]) : null); } faceOf[i] = id; for (let k = 0; k < nt; k++) TF[first + k] = id; first += nt; }
    const g = TR.geom.assemble(V, Tu, TF, { fits, tol: seg.noise, kind: dim === 3 ? 'solid' : 'surface' });
    delete g.closed; if (dim === 3) g.closed = true;
    for (let i = 0; i < F.length; i++) { const f = F[i], l = (fem.facets[faceOf[i]] = fem.facets[faceOf[i]] || []); let q = l.find((x) => x.type === f.t); if (!q) l.push((q = { type: f.t, n: 0, conn: [], elem: [], side: [] })); q.n++; q.conn.push(...f.n); q.elem.push(f.e); q.side.push(f.s); }
    for (const k in fem.facets) for (const q of fem.facets[k]) { q.conn = Int32Array.from(q.conn); q.elem = Int32Array.from(q.elem); q.side = Uint8Array.from(q.side); }
    /* edges are cut where a set of border segments starts or ends */
    const want = new Set(), segKey = (a, c) => (a < c ? a + ',' + c : c + ',' + a), inSet = new Map();
    plan.forEach((p, i) => { if (p.kind === 'edge') for (const q of p.segs) { const k = segKey(q[0], q[1]); inSet.set(k, (inSet.get(k) || '') + i + ';'); } if (p.kind === 'vertex') p.nodes.forEach((n) => want.add(n)); });
    const midOf = new Map(); F.forEach((f) => { if (f.n.length > f.nc) for (let i = 0; i < f.nc; i++) midOf.set(segKey(f.n[i], f.n[(i + 1) % f.nc]), f.n[f.nc + i]); });
    const mids = new Set(midOf.values()), vertAt = new Map(g.verts.map((q) => [back[q.vi], q.id])), old = g.edges; g.edges = [];
    const addVert = (n) => { let id = vertAt.get(n); if (id === undefined) { id = g.verts.length; g.verts.push({ id, p: at(X, n), vi: vOf.has(n) ? vOf.get(n) : null }); vertAt.set(n, id); } return id; };
    const newIds = new Map();
    for (const e of old) {
      const chain = Array.from(e.vi, (i) => back[i]), corner = chain.filter((n) => !mids.has(n)); // corners in order; a closed edge repeats the first
      if (corner.length < 2) { newIds.set(e.id, [g.edges.length]); g.edges.push(Object.assign({}, e, { id: g.edges.length })); continue; }
      const cutAt = [0]; for (let i = 1; i < corner.length - 1; i++) { const s0 = inSet.get(segKey(corner[i - 1], corner[i])) || '', s1 = inSet.get(segKey(corner[i], corner[i + 1])) || ''; if (s0 !== s1) cutAt.push(i); }
      let ring = corner; if (e.closed && cutAt.length > 1) { const k = cutAt[1]; ring = corner.slice(k).concat(corner.slice(1, k + 1)); const c2 = [0]; for (let i = 1; i < ring.length - 1; i++) { const s0 = inSet.get(segKey(ring[i - 1], ring[i])) || '', s1 = inSet.get(segKey(ring[i], ring[i + 1])) || ''; if (s0 !== s1) c2.push(i); } cutAt.splice(0, cutAt.length, ...c2); }
      cutAt.push(ring.length - 1); const ids = [];
      for (let k = 0; k + 1 < cutAt.length; k++) {
        const c = ring.slice(cutAt[k], cutAt[k + 1] + 1), whole = cutAt.length === 2, id = g.edges.length, full = [], conn = []; let quad = false;
        for (let i = 0; i + 1 < c.length; i++) { const m = midOf.get(segKey(c[i], c[i + 1])); full.push(c[i]); conn.push(c[i], c[i + 1]); if (m !== undefined) { full.push(m); conn.push(m); quad = true; } }
        full.push(c[c.length - 1]);
        const P = new Float64Array(3 * full.length); full.forEach((n, i) => P.set(at(X, n), 3 * i)); let len = 0; for (let i = 3; i < P.length; i += 3) len += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
        const closed = whole && e.closed;
        g.edges.push(Object.assign({}, e, { id, P, len, closed, vi: Uint32Array.from(full, (n) => vOf.get(n)), vs: closed ? [] : [addVert(c[0]), addVert(c[c.length - 1])] }));
        fem.lines[id] = { npl: quad ? 3 : 2, n: c.length - 1, conn: Int32Array.from(conn) }; ids.push(id);
      }
      newIds.set(e.id, ids);
    }
    for (const f of g.faces) f.edges = f.edges.flatMap((e) => newIds.get(e) || []);
    want.forEach(addVert);
    vertAt.forEach((id, n) => { fem.points[id] = n; });
    const segEdge = new Map(); for (const id in fem.lines) { const l = fem.lines[id]; for (let i = 0; i < l.conn.length; i += l.npl) segEdge.set(segKey(l.conn[i], l.conn[i + 1]), +id); }
    for (const p of plan) sets.push({ name: p.s.name, body: bi, kind: p.kind, ids: p.kind === 'body' ? [0] : p.kind === 'face' ? [...new Set(p.list.map((i) => faceOf[i]))] : p.kind === 'edge' ? [...new Set(p.segs.map((q) => segEdge.get(segKey(q[0], q[1]))))].filter((x) => x !== undefined) : p.nodes.map((n) => vertAt.get(n)) });
    return g;
  }
  /* beams: an edge runs between ends, forks, corners and named points */
  function lineBody(b, bi, fem, sets) {
    const X = fem.X, deg = new Map(), segs = [];
    for (const q of fem.blocks) for (let e = 0; e < q.ne; e++) { const a = q.conn[2 * e], c = q.conn[2 * e + 1]; segs.push([a, c, q.e0 + e]); for (const n of [a, c]) { let l = deg.get(n); if (!l) deg.set(n, (l = [])); l.push(segs.length - 1); } }
    const want = new Set(); for (const s of b.nodeSets || []) s.nodes.forEach((n) => want.add(n));
    const other = (s, n) => (segs[s][0] === n ? segs[s][1] : segs[s][0]);
    const bend = (n) => { const l = deg.get(n); if (l.length !== 2) return true; const u = v3.unit(v3.sub(at(X, n), at(X, other(l[0], n)))), w = v3.unit(v3.sub(at(X, other(l[1], n)), at(X, n))); return v3.dot(u, w) < 0.9998; };
    const verts = [], vertAt = new Map(), stop = (n) => want.has(n) || bend(n), add = (n) => { if (!vertAt.has(n)) { vertAt.set(n, verts.length); verts.push({ id: verts.length, p: at(X, n), vi: n }); } return vertAt.get(n); };
    for (const n of [...deg.keys()].sort((p, q) => p - q)) if (stop(n)) add(n);
    want.forEach(add); // a set may name a node no element uses
    const used = new Uint8Array(segs.length), edges = [];
    const walk = (n, s) => { const c = [n]; for (;;) { used[s] = 1; n = other(s, n); c.push(n); if (vertAt.has(n)) return c; const l = deg.get(n); s = l[0] === s ? l[1] : l[0]; if (used[s]) return c; } };
    const put = (c) => { const id = edges.length, P = new Float64Array(3 * c.length); c.forEach((n, i) => P.set(at(X, n), 3 * i)); let len = 0; for (let i = 3; i < P.length; i += 3) len += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]); edges.push({ id, type: 'line', vi: Uint32Array.from(c), closed: c[0] === c[c.length - 1], faces: [], c: null, axis: null, r: null, vs: [add(c[0]), add(c[c.length - 1])], P, len }); const conn = []; for (let i = 0; i + 1 < c.length; i++) conn.push(c[i], c[i + 1]); fem.lines[id] = { npl: 2, n: c.length - 1, conn: Int32Array.from(conn) }; };
    for (const n of [...vertAt.keys()]) for (const s of deg.get(n) || []) if (!used[s]) put(walk(n, s));
    for (let s = 0; s < segs.length; s++) if (!used[s]) { add(segs[s][0]); put(walk(segs[s][0], s)); } // closed rings
    vertAt.forEach((id, n) => { fem.points[id] = n; });
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], c = [0, 0, 0]; let len = 0;
    for (let i = 0; i < X.length; i++) { const k = i % 3; if (X[i] < lo[k]) lo[k] = X[i]; if (X[i] > hi[k]) hi[k] = X[i]; }
    for (const e of edges) { len += e.len; for (let i = 0; i + 5 < e.P.length; i += 3) { const l = Math.hypot(e.P[i + 3] - e.P[i], e.P[i + 4] - e.P[i + 1], e.P[i + 5] - e.P[i + 2]); for (let k = 0; k < 3; k++) c[k] += (l * (e.P[i + k] + e.P[i + 3 + k])) / 2; } }
    for (const s of b.nodeSets || []) { const all = new Set(s.nodes), whole = all.size === X.length / 3 && s.kind !== 'vertex'; sets.push({ name: s.name, body: bi, kind: whole ? 'body' : 'vertex', ids: whole ? [0] : [...all].map((n) => vertAt.get(n)) }); }
    return { id: null, kind: 'line', V: Float64Array.from(X), T: new Uint32Array(0), TF: new Int32Array(0), faces: [], edges, verts, prim: null, place: null, area: 0, vol: 0, len, c: c.map((x) => x / (len || 1)), bbox: [...lo, ...hi] };
  }

  TR.femMerge = function (doc, gparts) {
    const list = gparts.filter((g) => g.fem), key = new Map(), base = []; let nn = 0;
    const world = list.map((g) => { const p = g.place || { t: [0, 0, 0], r: [0, 0, 0] }, R = TR.rot(...p.r), X = g.fem.X, o = new Float64Array(X.length); for (let i = 0; i < X.length; i += 3) { const q = TR.mv(R, [X[i], X[i + 1], X[i + 2]]); o[i] = q[0] + p.t[0]; o[i + 1] = q[1] + p.t[1]; o[i + 2] = q[2] + p.t[2]; } return o; });
    const XS = [];
    list.forEach((g, i) => { // new number of every local node
      const f = g.fem, m = new Int32Array(f.nn), W = world[i];
      for (let n = 0; n < f.nn; n++) { const k = f.shared && f.ids ? f.shared + ':' + f.ids[n] : null, had = k != null ? key.get(k) : undefined; if (had !== undefined && Math.hypot(XS[3 * had] - W[3 * n], XS[3 * had + 1] - W[3 * n + 1], XS[3 * had + 2] - W[3 * n + 2]) < 1e-9 + 1e-9 * Math.abs(W[3 * n])) { m[n] = had; continue; } m[n] = nn; if (k != null && had === undefined) key.set(k, nn); XS.push(W[3 * n], W[3 * n + 1], W[3 * n + 2]); nn++; }
      base.push(m);
    });
    const out = { nn, X: Float64Array.from(XS), blocks: [], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, warnings: [] }; let e0 = 0;
    list.forEach((g, i) => {
      const f = g.fem, m = base[i], part = doc.parts.find((p) => p.id === g.id) || {}, start = e0, map = (c) => c.map((n) => m[n]); let size = 0, cnt = 0;
      for (const b of f.blocks) {
        const flat = g.kind === 'surface' && part.flat && part.flat !== 'shell' ? part.flat : null, type = flat ? { shl3: 'tri3', shl4: 'quad4' }[b.type] || b.type : g.kind === 'surface' ? { tri3: 'shl3', quad4: 'shl4' }[b.type] || b.type : b.type, r = { type, part: g.id, ne: b.ne, conn: map(b.conn), e0 };
        if (flat) r.flat = flat; out.blocks.push(r); e0 += b.ne;
        const E = TR.ET[b.type]; for (let e = 0; e < Math.min(b.ne, 400); e++) for (const [p, q] of E.edges) { const a = 3 * b.conn[e * E.npe + p], c = 3 * b.conn[e * E.npe + q]; size += Math.hypot(f.X[a] - f.X[c], f.X[a + 1] - f.X[c + 1], f.X[a + 2] - f.X[c + 2]); cnt++; }
      }
      for (const k in f.facets) { const l = f.facets[k].map((q) => ({ type: q.type, n: q.n, conn: map(q.conn), elem: q.elem.map((e) => e + start), side: q.side.slice() })); out.facets[g.id + ':' + k] = { type: l.length === 1 ? l[0].type : 'mixed', list: l }; }
      for (const k in f.lines) out.lines[g.id + ':' + k] = { npl: f.lines[k].npl, n: f.lines[k].n, conn: map(f.lines[k].conn) };
      for (const k in f.points) out.points[g.id + ':' + k] = m[f.points[k]];
      out.partNodes[g.id] = Int32Array.from(new Set(m)).sort(); out.h[g.id] = size / (cnt || 1);
    });
    out.ne = e0;
    return out;
  };
})();
