/* Raw finite element meshes as geometry: finds the skin of a mesh, splits it into faces, edges and corners, and joins such
   meshes into the mesh of a project. Used by the Abaqus, Nastran, Gmsh and VTK readers in io.js and by the deck readers.

   TR.femAsset(name, bodies, {shared}) -> { asset, sets }      raw nodes and elements -> an asset for parts of type 'mesh'
        bodies: [{ name, X:[3nn], blocks:[{type, conn}], ids?, skin? (TR.femSkin of the blocks, when it is already known),
                   nodeSets?:[{name, nodes, kind?:'auto'|'vertex', split? (may give faces, edges and points at once), faces? (never edges)}],
                   facetSets?:[{name, list:[[elem, side]]} | {name, at:[facets of the skin]}], edgeSets?:[{name, segs:[[node, node]]}] (borders of sheets, stretches of beams) }]
        asset = { kind:'mesh', name, shared, bodies:[GPart with .fem] }        sets: [{ name, body, kind:'face'|'edge'|'vertex'|'body', ids }]
        fem = { nn, X, blocks:[{type, ne, conn, e0}], facets:{faceId:[{type, n, conn, elem, side}]}, lines:{edgeId:{npl, n, conn}}, points:{vertId:node}, ids, shared }
   TR.femSkin(blocks) -> outside facets of a mesh, with a look-up by corner nodes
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
    const X = b.X instanceof Float64Array ? b.X : Float64Array.from(b.X), nn = X.length / 3, ints = (a) => (a instanceof Int32Array ? a : Int32Array.from(a)); let e0 = 0;
    const blocks = b.blocks.filter((q) => q.conn.length).map((q) => { const E = TR.ET[q.type], r = { type: q.type, ne: q.conn.length / E.npe, conn: ints(q.conn), e0 }; e0 += r.ne; return r; });
    const dim = blocks.length ? TR.ET[blocks[0].type].dim : 0, fem = { nn, X, blocks, facets: {}, lines: {}, points: {}, ids: b.ids ? ints(b.ids) : null, shared };
    const g = dim === 1 ? lineBody(b, bi, fem, sets) : skinBody(b, bi, fem, sets, dim);
    g.name = b.name || 'Body ' + (bi + 1); g.fem = fem;
    return g;
  }

  /* The outside of a mesh. Sides that two solids share cancel out; every element of a sheet is a facet of its own.
     -> { n, nodes:[8 per facet, corners first, -1 where there is none], nc, nt (corners, all nodes), e, s (element, side), find(a, b, c, d) -> facet with these corners or -1 } */
  TR.femSkin = function (blocks) {
    const dim = blocks.length ? TR.ET[blocks[0].type].dim : 0, solid = dim === 3; let nf = 0;
    for (const q of blocks) nf += (q.conn.length / TR.ET[q.type].npe) * (solid ? TR.ET[q.type].faces.length : 1);
    let size = 16; while (size < 1.6 * nf) size *= 2;
    const mask = size - 1, tab = new Int32Array(size).fill(-1), K = new Int32Array(4 * nf), dead = new Uint8Array(nf), E1 = new Int32Array(nf), S1 = new Uint8Array(nf), B1 = new Uint8Array(nf), k4 = new Int32Array(4);
    const sort = (a, b, c, d) => { let t; if (a > b) { t = a; a = b; b = t; } if (b > c) { t = b; b = c; c = t; } if (a > b) { t = a; a = b; b = t; } if (d < 0) d = 0x7fffffff; else { if (c > d) { t = c; c = d; d = t; } if (b > c) { t = b; b = c; c = t; } if (a > b) { t = a; a = b; b = t; } } k4[0] = a; k4[1] = b; k4[2] = c; k4[3] = d; };
    const start = () => { let h = Math.imul(k4[0], 73856093) ^ Math.imul(k4[1], 19349663) ^ Math.imul(k4[2], 83492791) ^ Math.imul(k4[3], 50331653); h ^= h >>> 15; return h & mask; };
    let f = 0, e0 = 0;
    blocks.forEach((q, bi) => {
      const E = TR.ET[q.type], c = q.conn, npe = E.npe, ne = c.length / npe, sides = solid ? E.faces.map((fc) => fc.slice(0, E.order === 2 ? fc.length / 2 : fc.length)) : [Array.from({ length: E.nc }, (_, i) => i)];
      for (let e = 0; e < ne; e++) for (let s = 0; s < sides.length; s++, f++) {
        const w = sides[s], o = e * npe; sort(c[o + w[0]], c[o + w[1]], c[o + w[2]], w.length > 3 ? c[o + w[3]] : -1);
        K.set(k4, 4 * f); E1[f] = e0 + e; S1[f] = s; B1[f] = bi;
        for (let j = start(); ; j = (j + 1) & mask) { const t = tab[j]; if (t < 0) { tab[j] = f; break; } const o2 = 4 * t; if (K[o2] === k4[0] && K[o2 + 1] === k4[1] && K[o2 + 2] === k4[2] && K[o2 + 3] === k4[3]) { if (solid) dead[t] = dead[f] = 1; break; } }
      }
      e0 += ne;
    });
    let n = 0; const to = new Int32Array(nf).fill(-1); for (let i = 0; i < nf; i++) if (!dead[i]) to[i] = n++;
    const r = { n, nodes: new Int32Array(8 * n).fill(-1), nc: new Uint8Array(n), nt: new Uint8Array(n), e: new Int32Array(n), s: new Uint8Array(n) }, first = []; e0 = 0; for (const q of blocks) { first.push(e0); e0 += q.conn.length / TR.ET[q.type].npe; }
    for (let i = 0; i < nf; i++) {
      const k = to[i]; if (k < 0) continue; const q = blocks[B1[i]], E = TR.ET[q.type], o = (E1[i] - first[B1[i]]) * E.npe, fc = solid ? E.faces[S1[i]] : null, m = fc ? fc.length : E.npe;
      for (let j = 0; j < m; j++) r.nodes[8 * k + j] = q.conn[o + (fc ? fc[j] : j)]; r.nt[k] = m; r.nc[k] = fc ? (E.order === 2 ? m / 2 : m) : E.nc; r.e[k] = E1[i]; r.s[k] = S1[i];
    }
    r.find = (a, b, c, d) => { sort(a, b, c, d == null ? -1 : d); for (let j = start(); ; j = (j + 1) & mask) { const t = tab[j]; if (t < 0) return -1; const o = 4 * t; if (K[o] === k4[0] && K[o + 1] === k4[1] && K[o + 2] === k4[2] && K[o + 3] === k4[3]) return to[t]; } };
    return r;
  };

  function skinBody(b, bi, fem, sets, dim) {
    const { X, blocks, nn } = fem, K = b.skin || TR.femSkin(blocks), nf = K.n, FN = K.nodes, seg = (a, c) => (a < c ? a * nn + c : c * nn + a);
    const type = (i) => (dim === 3 ? TR.facetType(true, K.nt[i]) : SHELLOF[blockType(K.e[i])]), blockType = (e) => { let k = blocks.length - 1; while (k > 0 && e < blocks[k].e0) k--; return blocks[k].type; };
    /* facets around every node */
    const p0 = new Int32Array(nn + 1); for (let i = 0; i < nf; i++) for (let k = 0; k < K.nt[i]; k++) p0[FN[8 * i + k] + 1]++; for (let i = 0; i < nn; i++) p0[i + 1] += p0[i];
    const at0 = new Int32Array(p0[nn]), fill = p0.slice(); for (let i = 0; i < nf; i++) for (let k = 0; k < K.nt[i]; k++) at0[fill[FN[8 * i + k]]++] = i;
    /* which sets are made of whole facets; those borders have to become face borders */
    const plan = []; let facetAt = null; const facetOf = (e, s) => { if (!facetAt) { facetAt = new Map(); for (let i = 0; i < nf; i++) facetAt.set(K.e[i] * 8 + K.s[i], i); } return facetAt.get(e * 8 + (dim === 3 ? s : 0)); };
    for (const s of b.facetSets || []) plan.push({ s, kind: 'face', list: s.at ? [...new Set(s.at)] : s.list.map((p) => facetOf(p[0], p[1])).filter((i) => i != null) });
    const rim = new Map(); // border segments of a sheet -> [corners.., mid]
    if (dim === 2) for (let i = 0; i < nf; i++) { const n = K.nc[i], o = 8 * i; for (let k = 0; k < n; k++) { const a = FN[o + k], c = FN[o + ((k + 1) % n)], key = seg(a, c); if (rim.has(key)) rim.set(key, null); else rim.set(key, K.nt[i] > n ? [a, c, FN[o + n + k]] : [a, c]); } }
    for (const s of b.edgeSets || []) { const l = s.segs.map((q) => rim.get(seg(q[0], q[1])) || null).filter(Boolean); if (l.length) plan.push({ s, kind: 'edge', segs: l }); }
    const mk = new Int32Array(nn), mc = new Int32Array(nn), mf = new Int32Array(nf); let st = 0;
    for (const s of b.nodeSets || []) {
      st++; const N = []; for (const k of s.nodes) if (mk[k] !== st) { mk[k] = st; N.push(k); } if (!N.length) continue;
      if (s.kind === 'vertex') { plan.push({ s, kind: 'vertex', nodes: N }); continue; }
      let cov = 0; const hit = (k) => { if (mc[k] !== st) { mc[k] = st; cov++; } };
      if (dim === 2 && !s.faces) { const l = []; for (const q of rim.values()) if (q && q.every((k) => mk[k] === st)) { l.push(q); q.forEach(hit); } if (l.length && cov === N.length) { plan.push({ s, kind: 'edge', segs: l }); continue; } for (const k of N) mc[k] = 0; cov = 0; }
      const cand = []; for (const k of N) for (let j = p0[k]; j < p0[k + 1]; j++) { const i = at0[j]; if (mf[i] === st) continue; mf[i] = st; let all = true; for (let q = 0; q < K.nt[i] && all; q++) all = mk[FN[8 * i + q]] === st; if (all) { cand.push(i); for (let q = 0; q < K.nt[i]; q++) hit(FN[8 * i + q]); } }
      if (cand.length && cov === N.length) plan.push({ s, kind: N.length === nn && dim === 2 ? 'body' : 'face', list: cand });
      else if (s.split && cand.length) { plan.push({ s, kind: 'face', list: cand }); plan.push({ s, kind: 'auto', nodes: N.filter((k) => mc[k] !== st) }); } else plan.push({ s, kind: 'auto', nodes: N });
    }
    const mark = new Int32Array(nf), mix = new Map(); plan.forEach((p, i) => { if (p.kind === 'face') for (const k of p.list) { const key = mark[k] * 65536 + i; let v = mix.get(key); if (v === undefined) mix.set(key, (v = mix.size + 1)); mark[k] = v; } });
    /* render points: only nodes on the skin */
    let nt = 0, nv = 0; for (let i = 0; i < nf; i++) nt += SPLIT[type(i)].length / 3;
    const vOf = new Int32Array(nn).fill(-1), Tu = new Uint32Array(3 * nt), cell = new Int32Array(nt), bk = new Int32Array(nn); { let q = 0, c = 0; for (let i = 0; i < nf; i++) { const sp = SPLIT[type(i)]; for (let k = 0; k < sp.length; k++) { const n = FN[8 * i + sp[k]]; if (vOf[n] < 0) { bk[nv] = n; vOf[n] = nv++; } Tu[q++] = vOf[n]; } for (let k = 0; k < sp.length; k += 3) cell[c++] = i; } }
    const back = bk.slice(0, nv), V = new Float64Array(3 * nv); for (let i = 0; i < nv; i++) { const n = 3 * back[i]; V[3 * i] = X[n]; V[3 * i + 1] = X[n + 1]; V[3 * i + 2] = X[n + 2]; }
    const sg = TR.geom.segment(V, Tu, { group: cell });
    /* one facet belongs to one face, and set borders split faces further */
    const faceKey = new Map(), TF = new Int32Array(nt), faceOf = new Int32Array(nf), fits = [], many = mix.size + 1; let first = 0;
    for (let i = 0; i < nf; i++) { const m = SPLIT[type(i)].length / 3, key = sg.TF[first] * many + mark[i]; let id = faceKey.get(key); if (id === undefined) { id = faceKey.size; faceKey.set(key, id); fits.push(sg.fits[sg.TF[first]] ? Object.assign({}, sg.fits[sg.TF[first]]) : null); } faceOf[i] = id; for (let k = 0; k < m; k++) TF[first + k] = id; first += m; }
    const g = TR.geom.assemble(V, Tu, TF, { fits, tol: sg.noise, kind: dim === 3 ? 'solid' : 'surface' });
    delete g.closed; if (dim === 3) g.closed = true;
    const groups = new Map(); for (let i = 0; i < nf; i++) { const k = faceOf[i] + ':' + type(i); let q = groups.get(k); if (!q) groups.set(k, (q = [])); q.push(i); }
    for (const [k, l] of groups) { const [f, t] = k.split(':'), m = K.nt[l[0]], conn = new Int32Array(m * l.length); l.forEach((i, j) => { for (let q = 0; q < m; q++) conn[m * j + q] = FN[8 * i + q]; }); (fem.facets[f] = fem.facets[f] || []).push({ type: t, n: l.length, conn, elem: Int32Array.from(l, (i) => K.e[i]), side: Uint8Array.from(l, (i) => K.s[i]) }); }
    /* edges are cut where a set of border segments starts or ends */
    const want = new Set(), inSet = new Map();
    plan.forEach((p, i) => { if (p.kind === 'edge') for (const q of p.segs) { const k = seg(q[0], q[1]); inSet.set(k, (inSet.get(k) || '') + i + ';'); } });
    const midOf = new Map(), isMid = new Uint8Array(nn); for (let i = 0; i < nf; i++) { const c = K.nc[i], o = 8 * i; if (K.nt[i] > c) for (let k = 0; k < c; k++) { const m = FN[o + c + k]; isMid[m] = 1; midOf.set(seg(FN[o + k], FN[o + ((k + 1) % c)]), m); } }
    const vertAt = new Map(g.verts.map((q) => [back[q.vi], q.id])), old = g.edges; g.edges = [];
    const addVert = (n) => { let id = vertAt.get(n); if (id === undefined) { id = g.verts.length; g.verts.push({ id, p: at(X, n), vi: vOf[n] >= 0 ? vOf[n] : null }); vertAt.set(n, id); } return id; };
    const newIds = new Map(), tag = (a, c) => inSet.get(seg(a, c)) || '';
    for (const e of old) {
      const chain = Array.from(e.vi, (i) => back[i]), corner = chain.filter((n) => !isMid[n]); // corners in order; a closed edge repeats the first
      if (corner.length < 2) { newIds.set(e.id, [g.edges.length]); g.edges.push(Object.assign({}, e, { id: g.edges.length })); continue; }
      const cutAt = [0]; for (let i = 1; i < corner.length - 1; i++) if (tag(corner[i - 1], corner[i]) !== tag(corner[i], corner[i + 1])) cutAt.push(i);
      let ring = corner; if (e.closed && cutAt.length > 1) { const k = cutAt[1]; ring = corner.slice(k).concat(corner.slice(1, k + 1)); const c2 = [0]; for (let i = 1; i < ring.length - 1; i++) if (tag(ring[i - 1], ring[i]) !== tag(ring[i], ring[i + 1])) c2.push(i); cutAt.splice(0, cutAt.length, ...c2); }
      cutAt.push(ring.length - 1); const ids = [];
      for (let k = 0; k + 1 < cutAt.length; k++) {
        const c = ring.slice(cutAt[k], cutAt[k + 1] + 1), whole = cutAt.length === 2, id = g.edges.length, full = [], conn = []; let quad = false;
        for (let i = 0; i + 1 < c.length; i++) { const m = midOf.get(seg(c[i], c[i + 1])); full.push(c[i]); conn.push(c[i], c[i + 1]); if (m !== undefined) { full.push(m); conn.push(m); quad = true; } }
        full.push(c[c.length - 1]);
        const P = new Float64Array(3 * full.length); full.forEach((n, i) => P.set(at(X, n), 3 * i)); let len = 0; for (let i = 3; i < P.length; i += 3) len += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1]);
        const closed = whole && e.closed;
        g.edges.push(Object.assign({}, e, { id, P, len, closed, vi: Uint32Array.from(full, (n) => vOf[n]), vs: closed ? [] : [addVert(c[0]), addVert(c[c.length - 1])] }));
        fem.lines[id] = { npl: quad ? 3 : 2, n: c.length - 1, conn: Int32Array.from(conn) }; ids.push(id);
      }
      newIds.set(e.id, ids);
    }
    for (const f of g.faces) f.edges = f.edges.flatMap((e) => newIds.get(e) || []);
    /* loose nodes that run along whole edges are those edges */
    for (const p of plan.slice()) {
      if (p.kind !== 'auto') continue; const N = p.nodes; p.kind = 'vertex'; if (N.length < 2) continue;
      st++; for (const k of N) mk[k] = st; const ids = []; let cov = 0; for (const id in fem.lines) { const c = fem.lines[id].conn; let all = true; for (let i = 0; i < c.length && all; i++) all = mk[c[i]] === st; if (!all) continue; ids.push(+id); for (const k of c) if (mc[k] !== -st) { mc[k] = -st; cov++; } }
      if (ids.length && cov === N.length) Object.assign(p, { kind: 'edge', ids }); else if (ids.length && p.s.split) { p.nodes = N.filter((k) => mc[k] !== -st); plan.push({ s: p.s, kind: 'edge', ids }); }
    }
    for (const p of plan) if (p.kind === 'vertex') p.nodes.forEach((n) => want.add(n));
    want.forEach(addVert);
    vertAt.forEach((id, n) => { fem.points[id] = n; });
    const segEdge = new Map(); if (inSet.size) for (const id in fem.lines) { const l = fem.lines[id]; for (let i = 0; i < l.conn.length; i += l.npl) segEdge.set(seg(l.conn[i], l.conn[i + 1]), +id); }
    for (const p of plan) sets.push({ name: p.s.name, body: bi, kind: p.kind, ids: p.kind === 'body' ? [0] : p.kind === 'face' ? [...new Set(p.list.map((i) => faceOf[i]))] : p.kind === 'edge' ? p.ids || [...new Set(p.segs.map((q) => segEdge.get(seg(q[0], q[1]))))].filter((x) => x !== undefined) : p.nodes.map((n) => vertAt.get(n)) });
    return g;
  }
  /* beams: an edge runs between ends, forks, corners and named points */
  function lineBody(b, bi, fem, sets) {
    const X = fem.X, deg = new Map(), segs = [];
    for (const q of fem.blocks) for (let e = 0; e < q.ne; e++) { const a = q.conn[2 * e], c = q.conn[2 * e + 1]; segs.push([a, c, q.e0 + e]); for (const n of [a, c]) { let l = deg.get(n); if (!l) deg.set(n, (l = [])); l.push(segs.length - 1); } }
    const want = new Set(); for (const s of b.nodeSets || []) s.nodes.forEach((n) => want.add(n));
    /* stretches that carry something of their own end at a corner */
    const pair = (a, c) => (a < c ? a + ',' + c : c + ',' + a), stretch = (b.edgeSets || []).map((s) => ({ s, k: new Set(s.segs.map((q) => pair(q[0], q[1]))) }));
    for (const { k } of stretch) for (const [n, l] of deg) { const c = l.filter((i) => k.has(pair(segs[i][0], segs[i][1]))).length; if (c && c < l.length) want.add(n); }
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
    for (const { s, k } of stretch) sets.push({ name: s.name, body: bi, kind: 'edge', ids: Object.keys(fem.lines).filter((id) => k.has(pair(fem.lines[id].conn[0], fem.lines[id].conn[1]))).map(Number) });
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], c = [0, 0, 0]; let len = 0;
    for (let i = 0; i < X.length; i++) { const k = i % 3; if (X[i] < lo[k]) lo[k] = X[i]; if (X[i] > hi[k]) hi[k] = X[i]; }
    for (const e of edges) { len += e.len; for (let i = 0; i + 5 < e.P.length; i += 3) { const l = Math.hypot(e.P[i + 3] - e.P[i], e.P[i + 4] - e.P[i + 1], e.P[i + 5] - e.P[i + 2]); for (let k = 0; k < 3; k++) c[k] += (l * (e.P[i + k] + e.P[i + 3 + k])) / 2; } }
    for (const s of b.nodeSets || []) { const all = new Set(s.nodes), whole = all.size === X.length / 3 && s.kind !== 'vertex'; sets.push({ name: s.name, body: bi, kind: whole ? 'body' : 'vertex', ids: whole ? [0] : [...all].map((n) => vertAt.get(n)) }); }
    return { id: null, kind: 'line', V: Float64Array.from(X), T: new Uint32Array(0), TF: new Int32Array(0), faces: [], edges, verts, prim: null, place: null, area: 0, vol: 0, len, c: c.map((x) => x / (len || 1)), bbox: [...lo, ...hi] };
  }

  TR.femMerge = function (doc, gparts) {
    const list = gparts.filter((g) => g.fem), key = new Map(), base = []; let nn = 0;
    const XS = new Float64Array(3 * list.reduce((n, g) => n + g.fem.nn, 0));
    list.forEach((g) => { // new number of every local node
      const f = g.fem, X = f.X, m = new Int32Array(f.nn), p = g.place || { t: [0, 0, 0], r: [0, 0, 0] }, R = TR.rot(...p.r), T = p.t, ids = f.shared ? f.ids : null; let had = null; if (ids) { had = key.get(f.shared); if (!had) key.set(f.shared, (had = new Map())); }
      for (let n = 0; n < f.nn; n++) {
        const a = X[3 * n], b = X[3 * n + 1], c = X[3 * n + 2], x = R[0] * a + R[1] * b + R[2] * c + T[0], y = R[3] * a + R[4] * b + R[5] * c + T[1], z = R[6] * a + R[7] * b + R[8] * c + T[2];
        if (had) { const q = had.get(ids[n]); if (q !== undefined && Math.hypot(XS[3 * q] - x, XS[3 * q + 1] - y, XS[3 * q + 2] - z) < 1e-9 + 1e-9 * Math.abs(x)) { m[n] = q; continue; } if (q === undefined) had.set(ids[n], nn); }
        m[n] = nn; XS[3 * nn] = x; XS[3 * nn + 1] = y; XS[3 * nn + 2] = z; nn++;
      }
      base.push(m);
    });
    const out = { nn, X: XS.slice(0, 3 * nn), blocks: [], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, warnings: [] }; let e0 = 0;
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
