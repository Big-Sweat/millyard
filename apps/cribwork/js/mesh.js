/* Cribwork mesher, front door.
     await TR.mesh.build(doc, geom, onProgress(pct, text), ctx) -> Mesh          (the Mesh record is described in CONTRACT.md)
     TR.mesh.pick(doc, geom, mesh, scope) -> { nodes, facets, lines, elems, parts }
     await TR.mesh.refineByError(doc, geom, mesh, errPerElement, target, onProgress, ctx) -> Mesh   finer where the error is, coarser where it is not
     TR.mesh.quality(mesh) -> Float32Array, one number 0..1 per element
   Quality: tetrahedra and triangles: 3 (2) x inscribed / circumscribed radius, times the smallest over the largest Jacobian for curved ones.
   Hexahedra, wedges, pyramids and quads: scaled Jacobian (smallest corner volume or area over the product of its sides).
   How a part is meshed: imported element meshes pass through; line parts become beams; surface parts become quads and triangles;
   solids become hexahedra when they are (or can be swept like) a simple block and otherwise tetrahedra. */
(function () {
  'use strict';
  const TR = globalThis.TR, S = TR.schema, M = (TR.mesh = {});
  const { sqrt, abs, max, min, hypot, ceil, round, PI, cbrt } = Math;
  const plainScope = (doc, s) => { for (let n = 0; s && s.kind === 'named' && n < 8; n++) { const q = (doc.named || []).find((x) => x.id === s.id); s = q ? q.scope : null; } return s; };

  /* ================= local sizing, sorted by part ================= */
  function locals(doc, geom) {
    const out = new Map(geom.parts.map((g) => [g.id, { body: Infinity, face: [], edge: [], vert: [], ball: [], div: new Map(), refine: [], method: null }]));
    const set = doc.mesh || {};
    const each = (scope, fn) => { const s = plainScope(doc, scope); if (!s) return; if (s.kind === 'all') { for (const g of geom.parts) fn(g, 'body', 0); return; } for (const [p, i] of s.items || []) { const g = geom.parts.find((q) => q.id === p); if (g) fn(g, s.kind, i); } };
    for (const l of set.locals || []) {
      if (l.off) continue; const kind = l.kind || l.type;
      if (kind === 'method') each(l.scope, (g) => { out.get(g.id).method = l.method; });
      else if (kind === 'refine') each(l.scope, (g, k, i) => out.get(g.id).refine.push([k, i, l.level || 1]));
      else if (kind === 'contactSize') { const c = (doc.connections || []).find((q) => q.id === l.contact); if (c && l.size > 0) for (const s of [c.a, c.b]) each(s, (g, k, i) => { const o = out.get(g.id); if (k === 'body') o.body = min(o.body, l.size); else (k === 'face' ? o.face : k === 'edge' ? o.edge : o.vert).push([i, l.size]); }); }
      else if (kind === 'size') {
        if (l.how === 'sphere') { const add = (g) => out.get(g.id).ball.push([l.c, l.r, l.size]); if (l.scope) each(l.scope, add); else geom.parts.forEach(add); }
        else if (l.how === 'div') each(l.scope, (g, k, i) => { const o = out.get(g.id), es = k === 'edge' ? [i] : k === 'face' ? (g.faces.find((f) => f.id === i) || { edges: [] }).edges : k === 'body' ? g.edges.map((e) => e.id) : []; for (const e of es) o.div.set(e, max(1, round(l.div || 1))); });
        else if (l.size > 0) each(l.scope, (g, k, i) => { const o = out.get(g.id); if (k === 'body') o.body = min(o.body, l.size); else (k === 'face' ? o.face : k === 'edge' ? o.edge : o.vert).push([i, l.size]); });
      }
    }
    return out;
  }

  /* ================= element size when none is given ================= */
  const TARGET = 9000; // solid elements in a part that is as chunky as it can be; thin parts end up with more
  function autoSize(gp) {
    const b = gp.bbox, dia = hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1;
    if (gp.kind === 'line') { const L = gp.edges.reduce((a, e) => a + e.len, 0); return L / max(20, 10 * gp.edges.length); }
    if (gp.kind === 'surface') return min(dia / 12, sqrt((gp.area || dia * dia) / 1600));
    return min(dia / 10, cbrt(gp.vol / (0.1 * TARGET)) || dia / 20);
  }
  M.autoSize = autoSize;
  /* rough count of tets a size field will give: from the skin for thin parts, from the volume for chunky ones */
  function guess(gp, F) {
    const V = gp.V, T = gp.T, nt = T.length / 3; let tri = 0, wsum = 0, asum = 0; let n = 0;
    const go = (a, b, c, d) => {
      const m = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3), h = F.at(m[0], m[1], m[2]), l = [hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]), hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2])], q = max(...l);
      if (q > 4 * h && d < 9 && n < 60000) { const i = l.indexOf(q), [p, r, s] = i === 0 ? [a, b, c] : i === 1 ? [b, c, a] : [c, a, b], x = [0, 1, 2].map((k) => (p[k] + r[k]) / 2); go(p, x, s, d + 1); go(x, r, s, d + 1); return; }
      n++; const w = TR.v3.cross(TR.v3.sub(b, a), TR.v3.sub(c, a)), A = hypot(w[0], w[1], w[2]) / 2; tri += A / (0.42 * h * h); wsum += A / h; asum += A;
    };
    const P = (i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]]; for (let t = 0; t < nt; t++) go(P(T[3 * t]), P(T[3 * t + 1]), P(T[3 * t + 2]), 0);
    const hs = asum / (wsum || 1), hb = 0.5 * (hs + F.hmax); return { tri, tet: gp.kind === 'solid' ? 1.4 * tri + gp.vol / (0.095 * hb ** 3) : tri };
  }
  M.guess = guess;

  /* ================= size field of one part ================= */
  /* spec: { h, user (size was given), set (doc.mesh), loc (local sizing), extra: [[p, h, r]] } */
  function fieldFor(gp, spec) {
    const { set, loc } = spec; let hmax = min(spec.h, loc.body); if (loc.body < Infinity && !spec.user) hmax = loc.body;
    const angle = set.angle > 0 ? min(set.angle, PI / 2) : PI / 6, budget0 = max(12000, 60000 * min(1, autoSize(gp) / hmax));
    const P = (v) => [gp.V[3 * v], gp.V[3 * v + 1], gp.V[3 * v + 2]];
    const make = (gapK, div, level) => {
      const F = new TR.msurf.SizeField(hmax * 0.8 ** level, set.growth || 1.6, 0), least = set.minSize > 0 ? min(set.minSize, hmax) : hmax / div;
      TR.msurf.shapeSizes(gp, F, { capture: set.capture !== false, angle: angle * 0.75 ** level, minSize: least, gapK: gp.kind === 'line' ? 0 : gapK * 0.7 ** level, short: !spec.fixed });
      const faceSrc = (i, h) => { for (let t = 0; t < gp.TF.length; t++) if (gp.TF[t] === i) F.tri(P(gp.T[3 * t]), P(gp.T[3 * t + 1]), P(gp.T[3 * t + 2]), h); };
      const edgeSrc = (i, h) => { const e = gp.edges.find((q) => q.id === i); if (e) for (let k = 0; k + 5 < e.P.length; k += 3) F.seg([e.P[k], e.P[k + 1], e.P[k + 2]], [e.P[k + 3], e.P[k + 4], e.P[k + 5]], h); };
      const vertSrc = (i, h) => { const v = gp.verts.find((q) => q.id === i); if (v) F.point(v.p, h); };
      for (const [i, h] of loc.face) faceSrc(i, h); for (const [i, h] of loc.edge) edgeSrc(i, h); for (const [i, h] of loc.vert) vertSrc(i, h); for (const [c, r, h] of loc.ball) F.point(c, h, r);
      for (const [i, n] of loc.div) { const e = gp.edges.find((q) => q.id === i); if (e) edgeSrc(i, e.len / n); }
      for (const [k, i, l] of loc.refine) { const h = hmax / 2 ** min(3, l); if (k === 'face') faceSrc(i, h); else if (k === 'edge') edgeSrc(i, h); else if (k === 'vertex') vertSrc(i, h); else F.hmax = min(F.hmax, h); }
      for (const [p, h, r] of spec.extra || []) F.point(p, h, r);
      return F.build();
    };
    if (spec.fixed) return (level) => make(spec.fixed[0], spec.fixed[1], level);
    /* loosen the narrow-place rule and the smallest size until the count is affordable */
    let gapK = 1.5, div = 30, F = null; const budget = gp.kind === 'solid' && spec.user ? min(4e5, max(budget0, 2 * guess(gp, make(20, 6, 0)).tet)) : budget0; // a size the person chose may cost what it costs, but thin walls alone may not blow it up
    for (const [k, d] of [[1.5, 30], [2, 20], [3, 15], [4.5, 12], [6, 10], [10, 8], [20, 6]]) { gapK = k; div = d; F = make(k, d, 0); if (gp.kind !== 'solid' || guess(gp, F).tet < budget) break; }
    let first = F; return (level) => { if (!level && first) { const f = first; first = null; return f; } return make(gapK, div, level); };
  }

  /* ================= one part ================= */
  async function solid(gp, spec, o) {
    const method = spec.loc.method || spec.set.method || 'auto', special = spec.loc.vert.length || spec.loc.ball.length || spec.loc.refine.length || spec.loc.face.length || (spec.extra || []).length;
    if (method !== 'tet' && !(method === 'auto' && special) && TR.mmap && TR.mmap.solid) { const r = TR.mmap.solid(gp, fieldFor(gp, Object.assign({ fixed: [0, 1000] }, spec))(0), { quad: o.quad, divs: spec.loc.div, strict: method === 'auto' }); if (r) return r; if (method === 'hex') o.warn('is not a shape that can be swept, so it was filled with tetrahedra.'); }
    const field = fieldFor(gp, spec), opt = { quad: o.quad, divs: spec.loc.div, tick: o.tick, maxNodes: 4e5, maxTri: 5e5 };
    try { const r = await TR.mtet.mesh(gp, field, opt); if (r.levels) o.warn('needed a finer mesh than asked for in narrow or tightly curved places.'); return r; }
    catch (e) {
      if (!(e instanceof TR.mtet.Fail)) throw e;
      if (TR.mtet.lattice) { const r = TR.mtet.lattice(gp, field(0), opt); if (r) { o.warn('has faces that cross or touch each other. It was meshed with a simpler method that rounds off sharp edges a little; repair the geometry for exact results.'); return r; } }
      const p = spec.name; TR.fail('“' + p + '” could not be meshed.', 'Its faces may cross or touch each other. Try a smaller element size, or repair the geometry.');
    }
  }
  /* sheets: shells in 3D or flat 2D elements */
  function sheet(gp, spec, o) {
    const flat = o.part.flat && o.part.flat !== 'shell' ? o.part.flat : null, F = fieldFor(gp, spec)(0), quad = flat && o.quad;
    let r = TR.mmap && TR.mmap.sheet ? TR.mmap.sheet(gp, F, { quad, divs: spec.loc.div, method: spec.loc.method }) : null;
    if (!r) r = triSheet(gp, F, spec.loc.div, quad);
    /* 2D elements must run counter-clockwise about +z */
    if (flat) for (const b of r.blocks) { const E = TR.ET[b.type], ne = b.conn.length / E.npe; let A = 0; for (let e = 0; e < ne; e++) { const c = e * E.npe, p = (i) => [r.X[3 * b.conn[c + i]], r.X[3 * b.conn[c + i] + 1]], a = p(0), q = p(1), s = p(E.nc - 1); A += (q[0] - a[0]) * (s[1] - a[1]) - (q[1] - a[1]) * (s[0] - a[0]); } if (A < 0) for (let e = 0; e < ne; e++) turn(b.conn, e * E.npe, E); }
    if (!flat) for (const b of r.blocks) b.type = { tri3: 'shl3', quad4: 'shl4' }[b.type] || b.type;
    const facets = {}; let e0 = 0; const FT = { shl3: 'tri3', shl4: 'quad4' };
    for (const b of r.blocks) { const E = TR.ET[b.type], ne = b.conn.length / E.npe, by = {}; for (let e = 0; e < ne; e++) { const f = b.face[e], g = (by[f] = by[f] || { type: FT[b.type] || b.type, conn: [], elem: [], side: [] }); for (let k = 0; k < E.npe; k++) g.conn.push(b.conn[e * E.npe + k]); g.elem.push(e0 + e); g.side.push(0); } for (const f in by) (facets[f] = facets[f] || []).push(by[f]); if (flat) b.flat = flat; e0 += ne; }
    r.facets = facets; return r;
  }
  const turn = (c, o, E) => { const n = E.nc, v = Array.from(c.slice(o, o + E.npe)), q = []; for (let i = 0; i < n; i++) q.push(v[(n - i) % n]); if (E.order === 2) for (let i = 0; i < n; i++) q.push(v[n + ((2 * n - 1 - i) % n)]); for (let i = 0; i < q.length; i++) c[o + i] = q[i]; };
  function triSheet(gp, F, divs, quad) {
    const m = TR.msurf.skin(gp, F, { divs }), X = m.P.slice(), nt = m.TF.length, npe = quad ? 6 : 3, conn = new Int32Array(nt * npe), face = new Int32Array(nt), mids = new Map(), N = 2 ** 25, lines = {}, points = {};
    const mid = (a, b, f, e) => { const k = a < b ? a * N + b : b * N + a; let v = mids.get(k); if (v !== undefined) return v; v = X.length / 3; mids.set(k, v); const x = [0, 1, 2].map((q) => (m.P[3 * a + q] + m.P[3 * b + q]) / 2), p = e >= 0 ? m.shape.projectEdge(e, x[0], x[1], x[2]) : m.shape.project(f, x[0], x[1], x[2]); X.push(p[0], p[1], p[2]); return v; };
    for (let t = 0; t < nt; t++) { face[t] = gp.faces[m.TF[t]].id; for (let c = 0; c < 3; c++) { conn[t * npe + c] = m.T[3 * t + c]; if (quad) conn[t * npe + 3 + c] = mid(m.T[3 * t + c], m.T[3 * t + ((c + 1) % 3)], m.TF[t], m.TE[3 * t + c]); } }
    m.sides((a, b, e) => { if (e < 0) return; const id = gp.edges[e].id, g = (lines[id] = lines[id] || { npl: quad ? 3 : 2, conn: [] }); g.conn.push(a, b); if (quad) g.conn.push(mid(a, b, 0, e)); });
    for (const [id, v] of m.vertNode) if (v >= 0) points[id] = v;
    return { X, blocks: [{ type: quad ? 'tri6' : 'tri3', conn, face }], lines, points };
  }
  /* beams: members that meet at a point share its node */
  function beams(gp, spec) {
    const X = [], conn = [], lines = {}, points = {}, F = fieldFor(gp, Object.assign({ fixed: [0, 1000] }, spec))(0), node = new Map();
    const add = (p) => { X.push(p[0], p[1], p[2]); return X.length / 3 - 1; }, key = (p) => p.map((x) => round(x / tol)).join(), b = gp.bbox, tol = 1e-7 * (hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) || 1);
    const end = (id, p) => { const v = gp.verts.find((q) => q.id === id), k = v ? 'v' + key(v.p) : 'p' + key(p); if (!node.has(k)) node.set(k, add(v ? v.p : p)); return node.get(k); };
    for (const v of gp.verts) points[v.id] = end(v.id, v.p);
    for (const e of gp.edges) {
      const D = TR.msurf.divide(e.P, F, { closed: e.closed, div: spec.loc.div.get(e.id) }), at = (s) => { let i = 0; while (i + 2 < D.cum.length && D.cum[i + 1] < s) i++; const w = (s - D.cum[i]) / (D.cum[i + 1] - D.cum[i] || 1); return [0, 1, 2].map((k) => e.P[3 * i + k] + w * (e.P[3 * i + 3 + k] - e.P[3 * i + k])); };
      const m = e.P.length / 3 - 1; let prev = end(e.vs && e.vs.length ? e.vs[0] : -1, [e.P[0], e.P[1], e.P[2]]); const g = (lines[e.id] = { npl: 2, conn: [] });
      for (let k = 1; k < D.s.length; k++) { const n = k === D.s.length - 1 ? end(e.vs && e.vs.length ? e.vs[1] : -1, [e.P[3 * m], e.P[3 * m + 1], e.P[3 * m + 2]]) : add(at(D.s[k])); conn.push(prev, n); g.conn.push(prev, n); prev = n; }
    }
    return { X, blocks: [{ type: 'beam2', conn }], facets: {}, lines, points };
  }

  /* ================= quality ================= */
  const v3 = TR.v3, HEXC = [[0, 1, 3, 4], [1, 2, 0, 5], [2, 3, 1, 6], [3, 0, 2, 7], [4, 7, 5, 0], [5, 4, 6, 1], [6, 5, 7, 2], [7, 6, 4, 3]], WEDC = [[0, 1, 2, 3], [1, 2, 0, 4], [2, 0, 1, 5], [3, 5, 4, 0], [4, 3, 5, 1], [5, 4, 3, 2]];
  function elemQ(type, X, c, o) {
    const E = TR.ET[type], P = (i) => { const n = 3 * c[o + i]; return [X[n], X[n + 1], X[n + 2]]; };
    if (E.beam) return 1;
    if (E.nc === 4 && E.dim === 3) {
      const a = P(0), b = P(1), d = P(2), e = P(3), u = v3.sub(b, a), v = v3.sub(d, a), w = v3.sub(e, a), x = v3.cross(u, v), y = v3.cross(v, w), z = v3.cross(w, u), V = v3.dot(x, w); if (!(V > 0)) return V < 0 ? -1 : 0;
      const A = v3.len(x) + v3.len(y) + v3.len(z) + v3.len(v3.cross(v3.sub(d, b), v3.sub(e, b))), uu = v3.dot(u, u), vv = v3.dot(v, v), ww = v3.dot(w, w), R = v3.len([0, 1, 2].map((k) => uu * y[k] + vv * z[k] + ww * x[k])) / (2 * V); let q = (3 * (V / A)) / R;
      if (E.order === 2) { const J = TR.mtet.jac10(X, c, o); q *= min(1, max(-1, J / V / 0.6)); } return q;
    }
    if (E.nc === 3) { const a = P(0), b = P(1), d = P(2), l1 = v3.len(v3.sub(b, a)), l2 = v3.len(v3.sub(d, b)), l3 = v3.len(v3.sub(a, d)), s = (l1 + l2 + l3) / 2, A2 = s * (s - l1) * (s - l2) * (s - l3); return A2 > 0 ? (8 * A2) / (s * l1 * l2 * l3) : 0; }
    if (E.nc === 4) { const p = [P(0), P(1), P(2), P(3)], N = v3.unit(v3.cross(v3.sub(p[2], p[0]), v3.sub(p[3], p[1]))); let q = 1; for (let i = 0; i < 4; i++) { const u = v3.sub(p[(i + 1) % 4], p[i]), v = v3.sub(p[(i + 3) % 4], p[i]); q = min(q, v3.dot(v3.cross(u, v), N) / (v3.len(u) * v3.len(v) || 1)); } return q; }
    const C = E.nc === 8 ? HEXC : E.nc === 6 ? WEDC : [[0, 1, 3, 4], [1, 2, 0, 4], [2, 3, 1, 4], [3, 0, 2, 4]], f = E.nc === 8 ? 1 : E.nc === 6 ? 2 / sqrt(3) : Math.SQRT2; let q = 1;
    for (const [i, j, k, l] of C) { const a = P(i), u = v3.sub(P(j), a), v = v3.sub(P(k), a), w = v3.sub(P(l), a); q = min(q, (f * v3.dot(v3.cross(u, v), w)) / (v3.len(u) * v3.len(v) * v3.len(w) || 1)); }
    return q;
  }
  M.quality = function (mesh) { let n = 0; for (const b of mesh.blocks) n += b.ne; const q = new Float32Array(n); for (const b of mesh.blocks) { const npe = TR.ET[b.type].npe; for (let e = 0; e < b.ne; e++) q[b.e0 + e] = elemQ(b.type, mesh.X, b.conn, e * npe); } return q; };
  M.elemQ = elemQ;
  function stats(mesh, t0) {
    const q = M.quality(mesh), hist = new Array(10).fill(0); let mn = 1, sum = 0, bad = 0;
    for (const x of q) { if (x < mn) mn = x; sum += x; if (x < 0.1) bad++; hist[max(0, min(9, Math.floor(x * 10)))]++; }
    const types = {}; for (const b of mesh.blocks) types[b.type] = (types[b.type] || 0) + b.ne;
    return { nn: mesh.nn, ne: q.length, qmin: q.length ? mn : 0, qavg: q.length ? sum / q.length : 0, badCount: bad, hist, types, time: (Date.now() - t0) / 1000 };
  }

  /* ================= all parts ================= */
  M.build = (doc, geom, onProgress, ctx) => run(doc, geom, onProgress, ctx, null);
  async function run(doc, geom, onProgress, ctx, extra) {
    const t0 = Date.now(), set = Object.assign(S.defaults(S.mesh), doc.mesh || {}), loc = locals(doc, geom), quad = set.order !== 'linear', say = onProgress || (() => {}), pause = async () => { if (ctx && ctx.tick) await ctx.tick(); };
    const mesh = { nn: 0, X: null, blocks: [], facets: {}, lines: {}, points: {}, partNodes: {}, h: {}, stats: null, warnings: [] }, XS = []; let e0 = 0;
    const offs = (doc.parts || []).filter((p) => p.suppressed).map((p) => p.id), todo = geom.parts.filter((g) => !offs.includes(g.id)), own = todo.filter((g) => !(g.fem && TR.femMerge)), fem = todo.filter((g) => g.fem && TR.femMerge);
    if (!todo.length) TR.fail('There is nothing to mesh yet.', 'Add a part first.');
    for (let i = 0; i < own.length; i++) {
      const gp = own[i], part = (doc.parts || []).find((p) => p.id === gp.id) || {}, name = part.name || 'Part', l = loc.get(gp.id);
      say(i / own.length, 'Meshing ' + name); await pause();
      const spec = { h: set.size > 0 ? set.size : autoSize(gp), user: set.size > 0, set, loc: l, name, extra: extra && extra[gp.id] }, warn = (t) => mesh.warnings.push('“' + name + '” ' + t);
      const o = { quad, part, warn, tick: async (p, t) => { say((i + p) / own.length, 'Meshing ' + name + ': ' + t); await pause(); } };
      let r; try { r = gp.kind === 'line' ? beams(gp, spec) : gp.kind === 'surface' ? sheet(gp, spec, o) : await solid(gp, spec, o); } catch (e) { if (e.plain || (TR.Cancelled && e instanceof TR.Cancelled)) throw e; e.message = 'Meshing “' + name + '” failed: ' + e.message; throw e; }
      const n0 = mesh.nn, nn = r.X.length / 3, E0 = e0; for (let k = 0; k < r.X.length; k++) XS.push(r.X[k]); mesh.nn += nn; let len = 0, cnt = 0;
      for (const b of r.blocks) {
        if (!b.conn.length) continue; const E = TR.ET[b.type], ne = b.conn.length / E.npe, conn = new Int32Array(b.conn.length); for (let k = 0; k < conn.length; k++) conn[k] = b.conn[k] + n0;
        const q = { type: b.type, part: gp.id, ne, conn, e0 }; if (b.flat) q.flat = b.flat; mesh.blocks.push(q); e0 += ne;
        const step = max(1, Math.floor(ne / 3000)); for (let e = 0; e < ne; e += step) for (const [p, s] of E.edges) { const a = 3 * b.conn[e * E.npe + p], c = 3 * b.conn[e * E.npe + s]; len += hypot(r.X[a] - r.X[c], r.X[a + 1] - r.X[c + 1], r.X[a + 2] - r.X[c + 2]); cnt++; }
      }
      const shift = (c) => { const q = new Int32Array(c.length); for (let k = 0; k < q.length; k++) q[k] = c[k] + n0; return q; };
      for (const f in r.facets) { const list = (Array.isArray(r.facets[f]) ? r.facets[f] : [r.facets[f]]).filter((g) => g.elem.length).map((g) => ({ type: g.type, n: g.elem.length, conn: shift(g.conn), elem: Int32Array.from(g.elem, (e) => e + E0), side: Uint8Array.from(g.side) })); if (list.length) mesh.facets[gp.id + ':' + f] = { type: list.length === 1 ? list[0].type : 'mixed', list }; }
      for (const e in r.lines) mesh.lines[gp.id + ':' + e] = { n: r.lines[e].conn.length / r.lines[e].npl, conn: shift(r.lines[e].conn), npl: r.lines[e].npl };
      for (const v in r.points) mesh.points[gp.id + ':' + v] = r.points[v] + n0;
      const pn = new Int32Array(nn); for (let k = 0; k < nn; k++) pn[k] = n0 + k; mesh.partNodes[gp.id] = pn; mesh.h[gp.id] = len / (cnt || 1);
    }
    if (fem.length) {
      const m = TR.femMerge(doc, fem), n0 = mesh.nn, E0 = e0, sh = (c) => c.map((n) => n + n0); for (const x of m.X) XS.push(x); mesh.nn += m.nn;
      for (const b of m.blocks) { mesh.blocks.push(Object.assign({}, b, { conn: sh(b.conn), e0: b.e0 + E0 })); e0 = max(e0, b.e0 + E0 + b.ne); }
      for (const k in m.facets) mesh.facets[k] = { type: m.facets[k].type, list: m.facets[k].list.map((g) => Object.assign({}, g, { conn: sh(g.conn), elem: g.elem.map((e) => e + E0) })) };
      for (const k in m.lines) mesh.lines[k] = Object.assign({}, m.lines[k], { conn: sh(m.lines[k].conn) }); for (const k in m.points) mesh.points[k] = m.points[k] + n0; for (const k in m.partNodes) mesh.partNodes[k] = sh(m.partNodes[k]); Object.assign(mesh.h, m.h); mesh.warnings.push(...(m.warnings || []));
    }
    mesh.X = Float64Array.from(XS); mesh.stats = stats(mesh, t0);
    if (mesh.stats.qmin <= 0) mesh.warnings.push('Some elements are badly shaped. Results near them may be off; try a smaller element size.');
    say(1, 'Mesh ready'); return mesh;
  }

  /* ================= what a scope covers ================= */
  M.pick = function (doc, geom, mesh, scope) {
    const s = plainScope(doc, scope) || (scope && scope.kind === 'named' ? { kind: 'face', items: [] } : null), all = !s || s.kind === 'all', on = new Uint8Array(mesh.nn), facets = [], lines = [], parts = []; let elems = null, count = 0;
    const hit = (c) => { for (let i = 0; i < c.length; i++) if (!on[c[i]]) { on[c[i]] = 1; count++; } }, add = (p) => { if (!parts.includes(p)) parts.push(p); };
    if (all || s.kind === 'body') { elems = []; const want = all ? null : new Set(s.items.map((i) => i[0])); for (const b of mesh.blocks) if (!want || want.has(b.part)) { add(b.part); for (let e = 0; e < b.ne; e++) elems.push(b.e0 + e); hit(b.conn); } elems = Int32Array.from(elems); }
    else for (const [p, i] of s.items || []) {
      const k = p + ':' + i;
      if (s.kind === 'face') { const f = mesh.facets[k]; if (!f) continue; add(p); for (const g of f.list) { facets.push(g); hit(g.conn); } }
      else if (s.kind === 'edge') { const l = mesh.lines[k]; if (!l) continue; add(p); lines.push(l); hit(l.conn); }
      else if (s.kind === 'vertex') { const n = mesh.points[k]; if (n === undefined) continue; add(p); hit([n]); }
    }
    const nodes = new Int32Array(count); for (let i = 0, k = 0; i < mesh.nn; i++) if (on[i]) nodes[k++] = i;
    return { nodes, facets, lines, elems, parts };
  };

  /* ================= adaptive refinement =================
     err: error energy (or any non-negative measure that falls with element size) per element. target: wanted share of today's total, e.g. 0.25.
     New size per element so that the error would be spread evenly: h_new = h (e_wanted / e)^(1/p), between a quarter and 1.5 times today's size. */
  M.refineByError = async function (doc, geom, mesh, err, target, onProgress, ctx) {
    const X = mesh.X, extra = {}; let total = 0, n = 0; for (const b of mesh.blocks) if (TR.ET[b.type].dim >= 2) for (let e = 0; e < b.ne; e++) { total += max(0, err[b.e0 + e] || 0); n++; } if (!(total > 0) || !n) return M.build(doc, geom, onProgress, ctx);
    const goal = ((target > 0 ? min(1, target) : 0.25) * total) / n;
    for (const b of mesh.blocks) {
      const E = TR.ET[b.type]; if (E.dim < 2) continue; const list = (extra[b.part] = extra[b.part] || []), p = E.dim + 2 * E.order;
      for (let e = 0; e < b.ne; e++) { const c = [0, 0, 0], o = e * E.npe; let h = 0; for (let k = 0; k < E.nc; k++) for (let q = 0; q < 3; q++) c[q] += X[3 * b.conn[o + k] + q] / E.nc; for (const [i, j] of E.edges) { const a = 3 * b.conn[o + i], d = 3 * b.conn[o + j]; h += hypot(X[a] - X[d], X[a + 1] - X[d + 1], X[a + 2] - X[d + 2]) / E.edges.length; } const f = (goal / max(1e-300, err[b.e0 + e] || 0)) ** (1 / p); if (f < 0.95) list.push([c, h * max(0.25, f), 0.4 * h]); }
    }
    return run(doc, geom, onProgress, ctx, extra);
  };
})();
