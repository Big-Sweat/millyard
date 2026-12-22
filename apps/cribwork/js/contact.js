/* Cribwork contact: ties and contact between parts whose meshes don't match, automatic pair detection, and contact conductance.

   How it works. The contact side is covered with integration points. Where the two surfaces face each other the points come from the true
   overlap of every facet pair (polygon clipping), so a uniform pressure passes exactly from one mesh to the other. Each point knows its place
   on both sides, the normal n (from target to contact side) and the gap g along n. Pressure p = max(0, lam - kn g); friction is a spring kt
   that slips at mu p. The points stay with the contact side; when things slide far they look for a new partner on the target side.

   TR.contact.attach(sys, conns)     called by TR.fe.build; fills sys.linContacts (constant stiffness) and sys.contacts (needs iterations).
                                     sys.contacts is used by static runs, and by transient ones when ctx.nlContact is set; elsewhere what touches stays joined
   C.sets [{ne, m, dofs}]            element groups for the assembler (dofs are full dof numbers, -1 where there is none)
   C.linKe(set, e, Ke)               stiffness of one pair of a linear contact
   C.eval(u, u0, o, cb)              forces and stiffness of a nonlinear contact, cb(set, e, fe, Ke, Ka); Ka = the part that isn't symmetric
   C.commit(u) C.update(u) C.augment(tol) C.result(u)
   status numbers in results: 0 far, 1 near, 2 sliding, 3 sticking (closed)
   TR.contact.detect(geom, tol)      touching faces of different parts, for automatic connections
   TR.contact.thermalPairs(doc, geom, mesh, opts)   conductance matrices between the two sides */
(function () {
  'use strict';
  const TR = globalThis.TR, CT = (TR.contact = {}), V = TR.v3, FE = TR.fe, fshape = FE.fshape, NF = FE.fn;
  const CORNERS = { tri3: 3, tri6: 3, quad4: 4, quad8: 4, line2: 2, line3: 2, point: 1 };
  const MID = { tri3: [1 / 3, 1 / 3], tri6: [1 / 3, 1 / 3], quad4: [0, 0], quad8: [0, 0], line2: [0, 0], line3: [0, 0], point: [0, 0] };
  const isLine = (t) => t === 'line2' || t === 'line3';

  /* ---------- boxes in a tree, for fast "what is near here" ---------- */
  class BVH {
    constructor(n, box) { // box(i, out6)
      this.n = n; const B = (this.B = new Float64Array(6 * n)), t = new Float64Array(6), c = new Float64Array(3 * n);
      for (let i = 0; i < n; i++) { box(i, t); B.set(t, 6 * i); for (let k = 0; k < 3; k++) c[3 * i + k] = t[k] + t[k + 3]; }
      this.ix = new Int32Array(n); for (let i = 0; i < n; i++) this.ix[i] = i;
      this.nb = []; this.nd = []; if (n) this.split(0, n, c);
    }
    split(a, b, c) {
      const id = this.nd.length, x = [1e300, 1e300, 1e300, -1e300, -1e300, -1e300], B = this.B, ix = this.ix; this.nd.push(null); this.nb.push(x);
      for (let q = a; q < b; q++) { const o = 6 * ix[q]; for (let k = 0; k < 3; k++) { if (B[o + k] < x[k]) x[k] = B[o + k]; if (B[o + k + 3] > x[k + 3]) x[k + 3] = B[o + k + 3]; } }
      if (b - a <= 6) { this.nd[id] = [a, b, -1, -1]; return id; }
      let k = 0; const s = [x[3] - x[0], x[4] - x[1], x[5] - x[2]]; if (s[1] > s[k]) k = 1; if (s[2] > s[k]) k = 2;
      const part = Array.from(ix.subarray(a, b)).sort((p, q) => c[3 * p + k] - c[3 * q + k]); ix.set(part, a);
      const m = (a + b) >> 1, l = this.split(a, m, c), r = this.split(m, b, c); this.nd[id] = [a, b, l, r]; return id;
    }
    query(lo, hi, cb) {
      if (!this.n) return; const st = [0], B = this.B;
      while (st.length) { const i = st.pop(), x = this.nb[i]; if (x[0] > hi[0] || x[1] > hi[1] || x[2] > hi[2] || x[3] < lo[0] || x[4] < lo[1] || x[5] < lo[2]) continue; const d = this.nd[i];
        if (d[2] < 0) { for (let q = d[0]; q < d[1]; q++) { const j = this.ix[q], o = 6 * j; if (B[o] <= hi[0] && B[o + 1] <= hi[1] && B[o + 2] <= hi[2] && B[o + 3] >= lo[0] && B[o + 4] >= lo[1] && B[o + 5] >= lo[2]) cb(j); } } else st.push(d[2], d[3]); }
    }
  }
  CT.BVH = BVH;

  /* ---------- one side of a contact ---------- */
  /* F = list of facets {type, nodes, elem, k0 (E/h of the element beneath), th, gf (geometry face), out(e) for 2D edges, two (no inside: shells)} */
  function side(sys, scope) {
    const doc = sys.doc, sc = FE.plain(doc, scope), F = [], its = sc.items ? sc.items.map((it) => ({ kind: sc.kind, items: [it] })) : [sc], X = sys.mesh.X;
    let nodes = 0;
    for (const s of its) {
      const pid = s.items[0][0], part = doc.parts.find((p) => p.id === pid); if (!part || part.suppressed) continue;
      const blocks = sys.blocks.filter((b) => b.part.id === pid); if (!blocks.length) continue; const b0 = blocks[0], mat = b0.mat, E = young(mat), flat = b0.o.flat, two = !!b0.E.shell, rigid = b0.rigid;
      const p = FE.pick(sys, s), th = b0.o.th || 1, gf = FE.gface(sys, s);
      const blockOf = (e) => blocks.find((b) => e >= b.e0 && e < b.e0 + b.ne);
      if (p.facets.length) for (const g of p.facets) { const n = NF[g.type]; for (let e = 0; e < g.n; e++) { const el = g.elem ? g.elem[e] : -1, b = el >= 0 ? blockOf(el) : null; F.push({ type: g.type, nodes: g.conn.slice(e * n, e * n + n), b, el, th: 1, gf, two, rigid, E, pid, flat, thk: two ? th : 0 }); } }
      else if (p.lines.length) for (const l of p.lines) { const n = l.npl, face = flat || two ? FE.lineSides(sys, l, pid) : null; for (let e = 0; e < l.n; e++) { const el = face ? face.elem(e) : -1; F.push({ type: n === 3 ? 'line3' : 'line2', nodes: l.conn.slice(e * n, e * n + n), b: el >= 0 ? blockOf(el) : b0, el, th: flat ? (flat === 'axi' ? 1 : th) : two ? th : 0, edge: true, side: face && flat ? (t) => face(e, t) : null, two: !flat, rigid, E, pid, flat, gf: null, thk: two ? th : 0 }); } }
      else for (const i of p.nodes) { F.push({ type: 'point', nodes: Int32Array.of(i), b: b0, el: -1, th: 0, two: true, rigid, E, pid, flat, gf: null, node: true, thk: two ? th : 0 }); nodes++; }
    }
    /* size and stiffness beneath each facet */
    let tot = 0, hs = 0; const xe = new Float64Array(60);
    for (const f of F) {
      const m = meas(X, f); f.A = m; f.h = f.type === 'point' ? sys.mesh.h[f.pid] || 1e-3 : isLine(f.type) ? m : Math.sqrt(m); let depth = f.h;
      if (f.b && f.el >= 0 && f.b.E.dim === 3 && !f.edge) { FE.gather(sys.X, f.b, f.el - f.b.e0, xe); const v = TR.el.vol(f.b.type, xe, f.b.o); depth = (v / m) * (f.b.type.startsWith('tet') ? 3 : f.b.type.startsWith('pyr') ? 2 : 1); }
      f.k0 = f.E / Math.max(depth, 0.05 * f.h); if (f.thk && !f.edge) f.k0 = Math.min(f.k0, (f.E * f.thk) / (f.h * f.h));
      if (isLine(f.type) && !f.flat && !f.th) f.th = f.h; // an edge of a solid acts as a strip one element wide
      tot += m; hs += f.h;
    }
    return { F, area: tot, h: F.length ? hs / F.length : 0, points: nodes === F.length, lines: F.every((f) => f.edge), rigid: F.length > 0 && F.every((f) => f.rigid) };
  }
  const young = (m) => { const p = TR.mat && TR.mat.at ? TR.mat.at(m, m.Tref || 295.15) : m; let E = +p.E || 1e9; if (m.hyper && m.hyper !== 'none' && m.hc && m.hc.length) { const c = m.hc.map((r) => +r[0] || 0), mu = m.hyper === 'neo' ? c[0] : m.hyper === 'ogden1' ? (c[0] * (c[1] || 2)) / 2 : m.hyper === 'yeoh' ? 2 * c[0] : 2 * (c[0] + (c[1] || 0)); E = 3 * mu; } if (m.ortho && m.ortho[0]) E = Math.min(+m.ortho[0][0], +m.ortho[0][1], +m.ortho[0][2]); return E; };
  function meas(X, f) {
    if (f.type === 'point') return 1;
    let a = 0; if (isLine(f.type)) FE.eachLineGP(X, [{ npl: f.nodes.length, n: 1, conn: f.nodes }], (x, t, w) => { a += w; }); else FE.eachFacetGP(X, [{ type: f.type, n: 1, conn: f.nodes }], (x, n, w) => { a += w; }); return a;
  }

  /* ---------- evaluating a facet ---------- */
  const _N = new Float64Array(8), _D = new Float64Array(16);
  /* position, tangents at (r,s) with coordinates X; result in object q */
  function at(f, r, s, X, q) {
    fshape(f.type, r, s, _N, _D); const n = f.nodes.length; q.x = [0, 0, 0]; q.a = [0, 0, 0]; q.b = [0, 0, 0];
    for (let i = 0; i < n; i++) { const p = 3 * f.nodes[i], N = _N[i], dr = _D[2 * i], ds = _D[2 * i + 1]; for (let k = 0; k < 3; k++) { const v = X[p + k]; q.x[k] += N * v; q.a[k] += dr * v; q.b[k] += ds * v; } }
    return q;
  }
  const normalOf = (f, q) => { if (isLine(f.type)) { if (f.side) { const t = V.unit(q.a), n0 = [t[1], -t[0], 0], o = f.side(t); return V.dot(n0, o) < 0 ? [-n0[0], -n0[1], 0] : n0; } return V.perp(V.unit(q.a)); } return f.type === 'point' ? [0, 0, 1] : V.unit(V.cross(q.a, q.b)); };
  const insideBy = (type, r, s) => (type[0] === 't' ? Math.max(-r, -s, r + s - 1) : type[0] === 'q' ? Math.max(Math.abs(r), Math.abs(s)) - 1 : type[0] === 'l' ? Math.abs(r) - 1 : 0);
  const clampRS = (type, r, s) => { if (type[0] === 't') { r = Math.max(0, r); s = Math.max(0, s); const t = r + s; if (t > 1) { const e = (t - 1) / 2; r -= e; s -= e; if (r < 0) { r = 0; s = 1; } if (s < 0) { s = 0; r = 1; } } return [r, s]; } if (type[0] === 'q') return [Math.max(-1, Math.min(1, r)), Math.max(-1, Math.min(1, s))]; if (type[0] === 'l') return [Math.max(-1, Math.min(1, r)), 0]; return [0, 0]; };
  /* follow the line x - g n until it meets the facet: solves x_m(r,s) + g n = x */
  function shoot(f, x, n, X, r0, s0) {
    let [r, s] = r0 == null ? MID[f.type] : [r0, s0], g = 0; const q = {};
    for (let it = 0; it < 14; it++) {
      at(f, r, s, X, q); const d = V.sub(x, q.x);
      if (isLine(f.type)) { // in the plane: unknowns r, g
        const [a, b] = [q.a, n], det = a[0] * b[1] - a[1] * b[0]; if (Math.abs(det) < 1e-14 * V.len(a)) return null;
        const rr = d[0] - g * n[0], ss = d[1] - g * n[1], dr = (rr * b[1] - ss * b[0]) / det, dg = (a[0] * ss - a[1] * rr) / det; r += dr; g += dg; if (Math.abs(r) > 4) return null; if (Math.abs(dr) < 1e-12) { at(f, r, 0, X, q); return { r, s: 0, g, q }; } continue;
      }
      const A = [q.a[0], q.b[0], n[0], q.a[1], q.b[1], n[1], q.a[2], q.b[2], n[2]], h = [d[0] - g * n[0], d[1] - g * n[1], d[2] - g * n[2]], z = FE.solveDense(A, h, 3); if (!z) return null;
      const cut = Math.min(1, 1.5 / Math.max(1e-9, Math.hypot(z[0], z[1]))); r += z[0] * cut; s += z[1] * cut; g += z[2] * (cut < 1 ? cut : 1);
      if (Math.abs(r) + Math.abs(s) > 8) return null; if (Math.abs(z[0]) + Math.abs(z[1]) < 1e-12) { at(f, r, s, X, q); return { r, s, g, q }; }
    }
    at(f, r, s, X, q); return { r, s, g: V.dot(V.sub(x, q.x), n), q };
  }
  /* closest point on a facet or line, held inside it */
  function closest(f, x, X) {
    if (f.type === 'point') { const q = {}; at(f, 0, 0, X, q); return { r: 0, s: 0, d: V.len(V.sub(x, q.x)), q }; }
    let best = null; const q = {}, starts = f.type[0] === 't' ? [[1 / 3, 1 / 3]] : [[0, 0]];
    for (let [r, s] of starts) {
      for (let it = 0; it < 25; it++) {
        at(f, r, s, X, q); const d = V.sub(x, q.x), aa = V.dot(q.a, q.a), ab = V.dot(q.a, q.b), bb = V.dot(q.b, q.b), da = V.dot(d, q.a), db = V.dot(d, q.b); let dr, ds = 0;
        if (isLine(f.type)) dr = da / aa; else { const det = aa * bb - ab * ab || 1e-300; dr = (da * bb - db * ab) / det; ds = (db * aa - da * ab) / det; }
        let [r1, s1] = clampRS(f.type, r + dr, s + ds);
        if (!isLine(f.type) && insideBy(f.type, r + dr, s + ds) > 0) { // slide along the edge that stopped it
          let bd = Infinity, bp = [r1, s1]; const E = f.type[0] === 't' ? [[0, 0, 1, 0], [1, 0, 0, 1], [0, 1, 0, 0]] : [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]], p = {};
          for (const [r0, s0, r2, s2] of E) { let t = 0.5; for (let k = 0; k < 8; k++) { at(f, r0 + t * (r2 - r0), s0 + t * (s2 - s0), X, p); const e = [0, 1, 2].map((c) => p.a[c] * (r2 - r0) + p.b[c] * (s2 - s0)), z = V.dot(V.sub(x, p.x), e) / (V.dot(e, e) || 1e-300); const t1 = Math.max(0, Math.min(1, t + z)); if (Math.abs(t1 - t) < 1e-12) break; t = t1; } at(f, r0 + t * (r2 - r0), s0 + t * (s2 - s0), X, p); const L = V.len(V.sub(x, p.x)); if (L < bd) { bd = L; bp = [r0 + t * (r2 - r0), s0 + t * (s2 - s0)]; } }
          [r1, s1] = bp; at(f, r1, s1, X, q); r = r1; s = s1; break;
        }
        const step = Math.abs(r1 - r) + Math.abs(s1 - s); r = r1; s = s1; if (step < 1e-13) break;
      }
      at(f, r, s, X, q); const L = V.len(V.sub(x, q.x)); if (!best || L < best.d) best = { r, s, d: L, q: { x: q.x, a: q.a, b: q.b } };
    }
    return best;
  }
  CT.closest = closest;
  /* axes riding on a facet at (r,s): first tangent, second, normal, as columns */
  function frame(m, p, X) { const q = {}; at(m, p.rm, p.sm, X, q); const n = normalOf(m, q), a = V.unit(q.a), b = V.cross(n, a); return [a[0], b[0], n[0], a[1], b[1], n[1], a[2], b[2], n[2]]; }
  const fbox = (F, X, pad) => (i, o) => { o[0] = o[1] = o[2] = 1e300; o[3] = o[4] = o[5] = -1e300; for (const a of F[i].nodes) for (let k = 0; k < 3; k++) { const v = X[3 * a + k]; if (v < o[k]) o[k] = v; if (v > o[k + 3]) o[k + 3] = v; } for (let k = 0; k < 3; k++) { o[k] -= pad; o[k + 3] += pad; } };

  /* ---------- convex clipping in a plane ---------- */
  function clip(P, Q) { // P clipped by convex counter-clockwise Q, both flat [x,y,...]
    let A = P;
    for (let i = 0, m = Q.length / 2; i < m && A.length; i++) {
      const j = (i + 1) % m, ex = Q[2 * j] - Q[2 * i], ey = Q[2 * j + 1] - Q[2 * i + 1], out = [], k = A.length / 2;
      const d = (q) => ex * (A[2 * q + 1] - Q[2 * i + 1]) - ey * (A[2 * q] - Q[2 * i]);
      for (let a = 0; a < k; a++) { const b = (a + 1) % k, da = d(a), db = d(b); if (da >= 0) out.push(A[2 * a], A[2 * a + 1]); if (da >= 0 !== db >= 0) { const t = da / (da - db); out.push(A[2 * a] + t * (A[2 * b] - A[2 * a]), A[2 * a + 1] + t * (A[2 * b + 1] - A[2 * a + 1])); } }
      A = out;
    }
    return A;
  }
  const area2 = (P) => { let s = 0; for (let i = 0, n = P.length / 2; i < n; i++) { const j = (i + 1) % n; s += P[2 * i] * P[2 * j + 1] - P[2 * j] * P[2 * i + 1]; } return s / 2; };
  const T3 = [[1 / 6, 1 / 6, 1 / 3], [2 / 3, 1 / 6, 1 / 3], [1 / 6, 2 / 3, 1 / 3]]; // exact for tri6; quad8 shape functions need the next rule up
  const T6 = (() => { const a = 0.445948490915965, b = 0.091576213509771, x = 0.22338158967801, y = 0.10995174365532; return [[a, a, x], [1 - 2 * a, a, x], [a, 1 - 2 * a, x], [b, b, y], [1 - 2 * b, b, y], [b, 1 - 2 * b, y]]; })();

  /* how far the straight-sided facet lies inside the true surface, measured outward: keeps faceted cylinders from touching too early or late */
  function sag(f, x, nOut) {
    const g = f.gf; if (!g || !(g.r > 0) || !(g.type === 'cylinder' || g.type === 'sphere')) return 0;
    let q; if (g.type === 'cylinder') { if (!g.axis) return 0; const d = V.unit(g.axis.d), v = V.sub(x, g.axis.o); q = V.sub(v, V.mul(d, V.dot(v, d))); } else q = V.sub(x, g.axis ? g.axis.o : g.c);
    const rho = V.len(q), o = V.dot(q, nOut) >= 0 ? 1 : -1, e = o * (g.r - rho); return Math.abs(e) < 0.2 * g.r ? e : 0;
  }

  /* ================================================================ the contact object */
  class Contact {
    constructor(sys, c, S, M, o) {
      this.sys = sys; this.c = c; this.id = c.id; this.type = o.type; this.mu = o.mu; this.S = S; this.M = M; this.nl = !!o.nl; this.large = !!o.large; this.pin = o.pin; this.ground = !!o.ground;
      this.unsym = this.type === 'frictional' && this.mu > 0.1; this.tie = this.type === 'bonded'; this.keep = this.tie || this.type === 'nosep'; this.warn = (t) => sys.warn(t);
      this.X = sys.X; this.fk = (+c.kn > 0 ? +c.kn : 1) * (o.kf || 1); this.ktf = this.type === 'nosep' || this.type === 'frictionless' ? 0 : this.tie ? 1 : 0.5;
    }
    /* ---- points at the start ---- */
    seed() {
      const S = this.S.F, M = this.M ? this.M.F : [], X = this.X, P = (this.P = []), pin = this.pin, bvh = (this.bvh = M.length ? new BVH(M.length, fbox(M, X, 0)) : null), lo = [0, 0, 0], hi = [0, 0, 0], q = {}, bx = new Float64Array(6);
      this.gapMin = Infinity; this.uncovered = 0;
      const near = (i, pad, cb) => { fbox(S, X, pad)(i, bx); for (let k = 0; k < 3; k++) { lo[k] = bx[k]; hi[k] = bx[k + 3]; } bvh.query(lo, hi, cb); };
      if (this.ground) { S.forEach((f, i) => this.rule(f, (r, s, w) => { at(f, r, s, X, q); const n = normalOf(f, q); P.push(pt(i, r, s, w, -1, 0, 0, V.mul(n, -1), 0)); })); return this.finish(); }
      S.forEach((f, i) => {
        if (f.type === 'point' || (isLine(f.type) && !f.flat) || M[0].type === 'point' || (isLine(M[0].type) && !M[0].flat)) { // edges and corners: nearest place on the other side
          this.rule(f, (r, s, w) => { at(f, r, s, X, q); const h = this.nearest(q.x, pin, X); if (!h) return; P.push(pt(i, r, s, w * (f.th || (f.node ? f.h * f.h : 1)), h.j, h.r, h.s, h.n, h.g)); }); return;
        }
        const nAvg = (at(f, ...MID[f.type], X, q), normalOf(f, q)), c0 = q.x, cand = []; near(i, pin * 1.0001, (j) => cand.push(j));
        if (isLine(f.type)) { // 2D edge against 2D edges: overlap along the tangent
          const t = V.unit(q.a), L = [0, 1].map((k) => { const p = 3 * f.nodes[k]; return (X[p] - c0[0]) * t[0] + (X[p + 1] - c0[1]) * t[1]; }), a0 = Math.min(...L), a1 = Math.max(...L);
          for (const j of cand) {
            const m = M[j], b = [0, 1].map((k) => { const p = 3 * m.nodes[k]; return (X[p] - c0[0]) * t[0] + (X[p + 1] - c0[1]) * t[1]; }), l = Math.max(a0, Math.min(...b)), u = Math.min(a1, Math.max(...b)); if (u - l < 1e-7 * (a1 - a0)) continue;
            const qm = {}; at(m, 0, 0, X, qm); if (V.dot(normalOf(m, qm), nAvg) > -0.2 && !m.two) continue;
            for (const [gx, gw] of [[-Math.sqrt(0.6), 5 / 9], [0, 8 / 9], [Math.sqrt(0.6), 5 / 9]]) {
              const a = (l + u) / 2 + (gx * (u - l)) / 2; let r = 0; for (let it = 0; it < 12; it++) { at(f, r, 0, X, q); const e = a - ((q.x[0] - c0[0]) * t[0] + (q.x[1] - c0[1]) * t[1]), d = q.a[0] * t[0] + q.a[1] * t[1]; r += e / d; if (Math.abs(e) < 1e-14 * (a1 - a0)) break; }
              at(f, r, 0, X, q); const J = V.len(q.a) / Math.abs(V.dot(q.a, t)), w = ((gw * (u - l)) / 2) * J * (f.flat === 'axi' ? 2 * Math.PI * q.x[0] : f.th); this.pair(f, i, r, 0, w, m, j, q, P);
            }
          }
          return;
        }
        const e1 = V.perp(nAvg), e2 = V.cross(nAvg, e1), flat = (g) => { const o = []; for (let k = 0; k < CORNERS[g.type]; k++) { const p = 3 * g.nodes[k], d = [X[p] - c0[0], X[p + 1] - c0[1], X[p + 2] - c0[2]]; o.push(V.dot(d, e1), V.dot(d, e2)); } return o; };
        const PS = flat(f), AS = area2(PS); let cover = 0;
        for (const j of cand) {
          const m = M[j]; let PM = flat(m); const am = area2(PM), qm = {}; at(m, ...MID[m.type], X, qm); const cn = V.dot(normalOf(m, qm), nAvg);
          if (!m.two && !f.two && cn > -0.2) continue; if (Math.abs(cn) < 0.2) continue;
          if (am < 0) { const r = []; for (let k = PM.length / 2 - 1; k >= 0; k--) r.push(PM[2 * k], PM[2 * k + 1]); PM = r; }
          const Z = clip(PS, PM), A = Z.length >= 6 ? area2(Z) : 0; if (A < 1e-5 * AS) continue; let used = false;
          for (let k = 1; k + 1 < Z.length / 2; k++) {
            const ax = Z[0], ay = Z[1], bx1 = Z[2 * k], by = Z[2 * k + 1], cx = Z[2 * k + 2], cy = Z[2 * k + 3], At = ((bx1 - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2; if (At < 1e-9 * AS) continue;
            for (const [u, v, wt] of f.type === 'quad8' || m.type === 'quad8' ? T6 : T3) {
              const tx = ax + u * (bx1 - ax) + v * (cx - ax), ty = ay + u * (by - ay) + v * (cy - ay); let [r, s] = MID[f.type], ok = false;
              for (let it = 0; it < 14; it++) { at(f, r, s, X, q); const d = V.sub(q.x, c0), ex = tx - V.dot(d, e1), ey = ty - V.dot(d, e2), a = V.dot(q.a, e1), b = V.dot(q.b, e1), c = V.dot(q.a, e2), dd = V.dot(q.b, e2), det = a * dd - b * c; const dr = (ex * dd - ey * b) / det, ds = (a * ey - c * ex) / det; r += dr; s += ds; if (Math.abs(dr) + Math.abs(ds) < 1e-13) { ok = true; break; } }
              if (!ok && insideBy(f.type, r, s) > 0.05) continue; at(f, r, s, X, q); const nn = V.cross(q.a, q.b), J = V.len(nn) / Math.max(1e-300, Math.abs(V.dot(nn, nAvg)));
              if (this.pair(f, i, r, s, wt * At * J, m, j, q, P)) used = true;
            }
          }
          if (used) cover += A;
        }
        f.cover = cover / AS;
        /* parts of the surface with nothing opposite may meet something later when things move far */
        if (cover < 0.98 * AS) { this.uncovered += AS - cover; if (this.nl && this.large && !this.keep) this.fill(f, i, AS, P); }
      });
      return this.finish();
    }
    rule(f, cb) { if (f.type === 'point') return cb(0, 0, 1); const q = {}; if (isLine(f.type)) { for (const [r, w] of [[-0.8611363115940526, 0.3478548451374538], [-0.3399810435848563, 0.6521451548625461], [0.3399810435848563, 0.6521451548625461], [0.8611363115940526, 0.3478548451374538]]) { at(f, r, 0, this.X, q); cb(r, 0, w * V.len(q.a)); } return; } const R = f.type[0] === 't' ? 'tri6' : 'quad8'; const pts = CT._rule[R], n = pts.length; for (let g = 0; g < n; g++) { at(f, pts[g][0], pts[g][1], this.X, q); cb(pts[g][0], pts[g][1], pts[g][2] * V.len(V.cross(q.a, q.b))); } }
    fill(f, i, AS, P) { // small tiles whose centre isn't covered
      const n = 4, q = {}, have = P.filter((p) => p.sf === i), tile = Math.sqrt(AS) / n;
      const put = (r, s, da) => { at(f, r, s, this.X, q); if (have.some((p) => V.len(V.sub(p.x0, q.x)) < 0.6 * tile)) return; const nn = V.cross(q.a, q.b), J = V.len(nn), p = pt(i, r, s, da * J, -1, 0, 0, V.mul(nn, -1 / J), 1e30); p.x0 = q.x; P.push(p); };
      if (f.type[0] === 't') for (let a = 0; a < n; a++) for (let b = 0; a + b < n; b++) { put((a + 1 / 3) / n, (b + 1 / 3) / n, 0.5 / (n * n)); if (a + b < n - 1) put((a + 2 / 3) / n, (b + 2 / 3) / n, 0.5 / (n * n)); }
      else for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) put(-1 + (2 * a + 1) / n, -1 + (2 * b + 1) / n, 4 / (n * n));
    }
    /* one integration point against one target facet */
    pair(f, i, r, s, w, m, j, q, P) {
      let n = V.mul(normalOf(f, q), -1); const h = shoot(m, q.x, n, this.X); if (!h || insideBy(m.type, h.r, h.s) > 0.12) return false;
      let g = h.g; if (f.two && !m.two) { const nm = normalOf(m, h.q); if (V.dot(nm, n) < 0) { n = V.mul(n, -1); g = -g; } } else if (f.two && m.two && g < 0) { n = V.mul(n, -1); g = -g; }
      if (Math.abs(g) > this.pin) return false;
      const p = pt(i, r, s, w, j, h.r, h.s, n, g); p.x0 = q.x; p.adj = -sag(f, q.x, V.mul(n, -1)) - sag(m, h.q.x, n); P.push(p); return true;
    }
    /* nearest place on the target side: used by edges, corners, and points that have slid away */
    nearest(x, reach, X, want) {
      const M = this.M.F, lo = x.map((v) => v - reach), hi = x.map((v) => v + reach); let best = null;
      this.bvh.query(lo, hi, (j) => { const c = closest(M[j], x, X); if (c.d <= reach && (!best || c.d < best.d - 1e-12 * reach)) best = { ...c, j }; });
      if (!best) return null; const m = M[best.j], d = V.sub(x, best.q.x); let n = normalOf(m, best.q);
      if (isLine(m.type) && !m.flat) { n = best.d > 1e-9 * reach ? V.unit(d) : n; } else if (m.type === 'point') n = best.d > 1e-9 * reach ? V.unit(d) : [0, 0, 1]; else if (m.two && (want ? V.dot(want, n) : V.dot(d, n)) < 0) n = V.mul(n, -1);
      best.n = n; best.g = V.dot(d, n); return best;
    }
    finish() {
      const S = this.S.F, M = this.M ? this.M.F : [], P = this.P, c = this.c, hAll = this.S.h; let lowest = Infinity;
      for (const p of P) {
        const f = S[p.sf], m = p.mf >= 0 ? M[p.mf] : null; let k = m ? (f.rigid ? m.k0 : m.rigid ? f.k0 : Math.min(f.k0, m.k0)) : f.k0; if (f.rigid && !m && M.length) k = M[0].k0;
        p.kn = this.fk * k; p.Ns = new Float64Array(f.nodes.length); fshape(f.type, p.r, p.s, _N, _D); for (let i = 0; i < p.Ns.length; i++) p.Ns[i] = _N[i]; if (m) this.setM(p, m);
        if (p.mf >= 0 || this.ground) { p.gI = p.g + (p.adj || 0); if (Math.abs(p.gI) < 1e-5 * hAll) p.gI = 0; if (p.gI < lowest) lowest = p.gI; }
      }
      this.gapMin = lowest; const shift = c.offset === 'touch' && lowest < Infinity ? -lowest : c.offset === 'offset' ? -(typeof c.offBy === 'number' ? c.offBy : 0) : 0;
      for (const p of P) { p.g0 = p.mf >= 0 || this.ground ? p.gI + shift - p.g : (p.adj || 0) + shift; p.start = p.g + p.g0; } // effective gap = measured gap + g0
      this.shift = shift; this.regroup(true); return this;
    }
    setM(p, m) { fshape(m.type, p.rm, p.sm, _N, _D); p.Nm = p.Nm && p.Nm.length === m.nodes.length ? p.Nm : new Float64Array(m.nodes.length); for (let i = 0; i < p.Nm.length; i++) p.Nm[i] = _N[i]; if (this.tie && (Math.abs(p.g) > 1e-9 * this.pin || this.rotTie(p))) this.lever(p, m); else p.G = null; }
    rotTie(p) { const f = this.S.F[p.sf], sys = this.sys; return this.tie && f.two && (f.edge || f.node) && sys.nd[f.nodes[0]] === 6; }
    /* how the target surface tilts when its nodes move: spin = sum G_j u_j (no spin about the normal) */
    lever(p, m) {
      const n = m.nodes.length, G = (p.G = new Float64Array(9 * n)); if (isLine(m.type) && !m.flat) return; if (m.type === 'point') return;
      const q = {}; at(m, p.rm, p.sm, this.Xc || this.X, q); const nm = m.flat ? p.n : V.unit(V.cross(q.a, q.b)); let A1, A2; // dual tangents
      if (m.flat) { A1 = V.mul(q.a, 1 / V.dot(q.a, q.a)); A2 = [0, 0, 0]; } else { const aa = V.dot(q.a, q.a), ab = V.dot(q.a, q.b), bb = V.dot(q.b, q.b), det = aa * bb - ab * ab; A1 = V.sub(V.mul(q.a, bb / det), V.mul(q.b, ab / det)); A2 = V.sub(V.mul(q.b, aa / det), V.mul(q.a, ab / det)); }
      const c1 = V.cross(nm, A1), c2 = V.cross(nm, A2);
      for (let j = 0; j < n; j++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) G[9 * j + 3 * a + b] = -(c1[a] * _D[2 * j] + c2[a] * _D[2 * j + 1]) * nm[b];
    }
    /* ---- element groups: one element per (contact facet, target facet) ---- */
    regroup(fresh) {
      const pairs = fresh ? (this.pairs = new Map()) : this.pairs; let added = !!fresh; for (const p of pairs.values()) p.pts = [];
      for (const p of this.P) { if (p.mf < 0 && !this.ground) { p.pr = null; continue; } const k = p.sf * 1e6 + p.mf + 1; let q = pairs.get(k); if (!q) { pairs.set(k, (q = { sf: p.sf, mf: p.mf, pts: [] })); added = true; } q.pts.push(p); p.pr = q; }
      if (!added) return false;
      const by = new Map(), sys = this.sys;
      for (const q of pairs.values()) { const f = this.S.F[q.sf], m = q.mf >= 0 ? this.M.F[q.mf] : null, nn = f.nodes.length + (m ? m.nodes.length : 0), rot = q.pts.length ? this.rotTie(q.pts[0]) : q.rot; q.rot = rot; q.nn = nn; q.m = 3 * nn * (rot ? 2 : 1); if (!by.has(q.m)) by.set(q.m, []); by.get(q.m).push(q); }
      this.sets = [...by].map(([m, list]) => { const dofs = new Int32Array(m * list.length).fill(-1); list.forEach((q, e) => { const f = this.S.F[q.sf], mm = q.mf >= 0 ? this.M.F[q.mf] : null, nodes = mm ? [...f.nodes, ...mm.nodes] : f.nodes, o = e * m; for (let i = 0; i < nodes.length; i++) { const d = sys.off[nodes[i]], nd = sys.nd[nodes[i]]; for (let k = 0; k < Math.min(3, nd); k++) dofs[o + 3 * i + k] = d + k; if (q.rot && nd === 6) for (let k = 0; k < 3; k++) dofs[o + 3 * q.nn + 3 * i + k] = d + 3 + k; } }); return { ne: list.length, m, dofs, pairs: list }; });
      return true;
    }
    /* 3x3 blocks linking the relative motion of a tied point to each node, including the lever across a gap */
    blocks(p, q) { const ns = p.Ns.length, nn = q.nn, B = new Float64Array(9 * nn), gv = p.g; for (let i = 0; i < ns; i++) B[9 * i] = B[9 * i + 4] = B[9 * i + 8] = p.Ns[i]; const n = p.n, r = p.arm || [n[0] * gv, n[1] * gv, n[2] * gv]; for (let j = 0; j < p.Nm.length; j++) { const o = 9 * (ns + j); B[o] = B[o + 4] = B[o + 8] = -p.Nm[j]; if (p.G && gv) { const G = p.G, k = 9 * j; for (let b = 0; b < 3; b++) { const g0 = G[k + b], g1 = G[k + 3 + b], g2 = G[k + 6 + b]; B[o + b] -= g1 * r[2] - g2 * r[1]; B[o + 3 + b] -= g2 * r[0] - g0 * r[2]; B[o + 6 + b] -= g0 * r[1] - g1 * r[0]; } } } return B; }
    /* constant stiffness: ties, no separation, and contact that a linear analysis treats as closed */
    linKe(set, e, Ke) {
      const q = set.pairs[e], m = set.m, nn = q.nn; Ke.fill(0, 0, m * m);
      for (const p of q.pts) {
        if (!this.on(p)) continue; const kn = p.kn * p.w, kt = kn * this.ktf, n = p.n, D = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) D[3 * a + b] = (kn - kt) * n[a] * n[b] + (a === b ? kt : 0);
        if (p.G && p.g) this.addB(Ke, m, nn, this.blocks(p, q), D); else this.addN(Ke, m, p, D);
        if (q.rot) this.addRot(Ke, m, p, q);
      }
      return Ke;
    }
    on(p) { return this.keep || p.closed; }
    addN(Ke, m, p, D) { const ns = p.Ns.length, nm = p.Nm ? p.Nm.length : 0, nn = ns + nm; for (let i = 0; i < nn; i++) { const bi = i < ns ? p.Ns[i] : -p.Nm[i - ns]; if (!bi) continue; for (let j = 0; j < nn; j++) { const b = bi * (j < ns ? p.Ns[j] : -p.Nm[j - ns]); if (!b) continue; for (let a = 0; a < 3; a++) { const r = (3 * i + a) * m + 3 * j; Ke[r] += b * D[3 * a]; Ke[r + 1] += b * D[3 * a + 1]; Ke[r + 2] += b * D[3 * a + 2]; } } } }
    addB(Ke, m, nn, B, D) { const DB = new Float64Array(9 * nn); for (let j = 0; j < nn; j++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let s = 0; for (let k = 0; k < 3; k++) s += D[3 * a + k] * B[9 * j + 3 * k + b]; DB[9 * j + 3 * a + b] = s; } for (let i = 0; i < nn; i++) for (let j = 0; j < nn; j++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let s = 0; for (let k = 0; k < 3; k++) s += B[9 * i + 3 * k + a] * DB[9 * j + 3 * k + b]; Ke[(3 * i + a) * m + 3 * j + b] += s; } }
    /* shell edges tied to a surface also keep their angle to it */
    rotRows(p, q) {
      const mm = this.M.F[p.mf], ns = p.Ns.length, nn = q.nn, sys = this.sys, R = new Float64Array(18 * nn), full = sys.nd[mm.nodes[0]] === 6; // [3 x 3nn for u | 3 x 3nn for rotations]
      const P = [1, 0, 0, 0, 1, 0, 0, 0, 1], n = p.n; if (!full) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) P[3 * a + b] -= n[a] * n[b];
      const put = (k, i, a, b, v) => { R[9 * nn * k + 9 * i + 3 * a + b] += v; };
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { for (let i = 0; i < ns; i++) put(1, i, a, b, P[3 * a + b] * p.Ns[i]); for (let j = 0; j < p.Nm.length; j++) if (full) put(1, ns + j, a, b, -P[3 * a + b] * p.Nm[j]); else if (p.G) put(0, ns + j, a, b, -p.G[9 * j + 3 * a + b]); }
      return full || p.G ? R : null;
    }
    addRot(Ke, m, p, q) {
      const R = this.rotRows(p, q); if (!R) return; const t = this.S.F[p.sf].thk || this.S.h, k = (p.kn * p.w * t * t) / 12, nn = q.nn;
      const col = (I) => { const i = (I / 3) | 0, b = I % 3, z = i < nn ? 9 * i : 9 * nn + 9 * (i - nn); return [R[z + b], R[z + 3 + b], R[z + 6 + b]]; }; const C = []; for (let I = 0; I < 6 * nn; I++) C.push(col(I));
      for (let I = 0; I < 6 * nn; I++) { const a = C[I]; if (!a[0] && !a[1] && !a[2]) continue; for (let J = 0; J < 6 * nn; J++) { const b = C[J]; Ke[I * m + J] += k * (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]); } }
    }
    /* what this contact holds, as plain equations: used to look for parts that can drift away */
    ties(cb) {
      let step = Math.max(1, Math.floor(this.P.length / 400));
      const sys = this.sys, h = this.S.h; for (let k = 0; k < this.P.length; k += step) {
        const p = this.P[k]; if (p.mf < 0 && !this.ground) continue; if (!this.keep && !(p.start <= 1e-3 * h || (this.nl && p.start < Math.max(0, this.gapMin + this.shift) + 0.02 * h))) continue;
        const f = this.S.F[p.sf], m = p.mf >= 0 ? this.M.F[p.mf] : null, dirs = this.ktf ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : [p.n];
        if (p.G && p.g && this.tie) { const B = this.blocks(p, p.pr), nodes = [...f.nodes, ...m.nodes]; for (const d of dirs) { const D = [], C = []; nodes.forEach((i, a) => { for (let b = 0; b < Math.min(3, sys.nd[i]); b++) { D.push(sys.off[i] + b); C.push(d[0] * B[9 * a + b] + d[1] * B[9 * a + 3 + b] + d[2] * B[9 * a + 6 + b]); } }); cb(D, C); } }
        else for (const d of dirs) { const D = [], C = [], add = (i, w) => { for (let b = 0; b < Math.min(3, sys.nd[i]); b++) if (d[b]) { D.push(sys.off[i] + b); C.push(w * d[b]); } }; f.nodes.forEach((i, a) => add(i, p.Ns[a])); if (m) m.nodes.forEach((i, a) => add(i, -p.Nm[a])); cb(D, C); }
        if (p.pr && p.pr.rot) { const R = this.rotRows(p, p.pr), nodes = [...f.nodes, ...m.nodes], nn = nodes.length; if (R) for (let a = 0; a < 3; a++) { const D = [], C = []; nodes.forEach((i, j) => { for (let b = 0; b < 3; b++) { if (b < sys.nd[i] && R[9 * j + 3 * a + b]) { D.push(sys.off[i] + b); C.push(R[9 * j + 3 * a + b]); } if (sys.nd[i] === 6 && R[9 * nn + 9 * j + 3 * a + b]) { D.push(sys.off[i] + 3 + b); C.push(R[9 * nn + 9 * j + 3 * a + b]); } } }); if (D.length) cb(D, C); } }
      }
    }

    /* ---- nonlinear ---- */
    begin() { for (const p of this.P) { p.lam = 0; p.p = 0; p.t0 = [0, 0, 0]; p.t = [0, 0, 0]; p.st = 1; p.slide = 0; p.slide0 = 0; p.pc = 0; } }
    /* relative motion of a point between two displacement fields */
    rel(p, u, u0) { const f = this.S.F[p.sf], m = p.mf >= 0 ? this.M.F[p.mf] : null, sys = this.sys, d = [0, 0, 0]; const add = (i, w) => { const o = sys.off[i], k = sys.nd[i]; d[0] += w * (u[o] - (u0 ? u0[o] : 0)); d[1] += w * (u[o + 1] - (u0 ? u0[o + 1] : 0)); if (k > 2) d[2] += w * (u[o + 2] - (u0 ? u0[o + 2] : 0)); }; for (let i = 0; i < f.nodes.length; i++) add(f.nodes[i], p.Ns[i]); if (m) for (let i = 0; i < m.nodes.length; i++) add(m.nodes[i], -p.Nm[i]); return d; }
    /* current places, normals and partners when displacements are large. true = new pairs appeared, so the matrix pattern must grow */
    update(u) {
      if (!this.large) return false; const sys = this.sys, X = sys.X, Xc = (this.Xc = this.Xc || new Float64Array(X.length)); Xc.set(X); for (let i = 0; i < sys.nx; i++) { const d = sys.off[i], k = sys.nd[i]; if (k >= 2) { Xc[3 * i] += u[d]; Xc[3 * i + 1] += u[d + 1]; if (k > 2) Xc[3 * i + 2] += u[d + 2]; } }
      const S = this.S.F, M = this.M ? this.M.F : []; if (this.ground) return false; let tree = false; const q = {}, reach = 1.5 * Math.max(this.pin, this.S.h);
      for (const p of this.P) {
        const f = S[p.sf]; if (this.tie) { // the offset between the sides turns with the target
          const m = M[p.mf], turns = !(m.type === 'point' || (isLine(m.type) && !m.flat)); if (!p.loc) { const d = this.apart(p, X); if (turns) { const R = frame(m, p, X); p.flip = V.dot([R[2], R[5], R[8]], p.n) < 0 ? -1 : 1; p.loc = TR.mv(FE.tr3(R), d); } else p.loc = d; }
          if (turns) { const R = frame(m, p, Xc); p.arm = TR.mv(R, p.loc); p.n = V.mul([R[2], R[5], R[8]], p.flip); this.setM(p, m); } else p.arm = p.loc; continue; }
        if (f.type === 'point' || (isLine(f.type) && !f.flat) || f.two) { at(f, p.r, p.s, Xc, q); if (!tree) { this.bvh = new BVH(M.length, fbox(M, Xc, 0)); tree = true; } const h = this.nearest(q.x, reach, Xc, p.n); if (h) { p.mf = h.j; p.rm = h.r; p.sm = h.s; p.n = h.n; p.g = h.g; this.setM(p, M[h.j]); } else p.mf = -1; continue; }
        at(f, p.r, p.s, Xc, q); const n = V.mul(normalOf(f, q), -1); let h = p.mf >= 0 ? shoot(M[p.mf], q.x, n, Xc, p.rm, p.sm) : null, j = p.mf;
        if (!h || insideBy(M[p.mf].type, h.r, h.s) > 1e-6) {
          if (!tree) { this.bvh = new BVH(M.length, fbox(M, Xc, 0)); tree = true; } let best = null; const x = q.x, a = V.add(x, V.mul(n, reach)), b = V.sub(x, V.mul(n, reach)), pad = 0.02 * this.M.h;
          this.bvh.query(a.map((v, k) => Math.min(v, b[k]) - pad), a.map((v, k) => Math.max(v, b[k]) + pad), (i) => { const z = shoot(M[i], x, n, Xc); if (!z || Math.abs(z.g) > reach) return; const out = insideBy(M[i].type, z.r, z.s); if (out > 0.02 || (V.dot(normalOf(M[i], z.q), n) < 0.1 && !M[i].two)) return; const c = Math.max(0, out) * this.M.h * 10 + Math.abs(z.g); if (!best || c < best.c) best = { c, z, i }; });
          if (best) { h = best.z; j = best.i; } else if (h && insideBy(M[p.mf].type, h.r, h.s) < 0.05) j = p.mf; else j = -1;
        }
        p.mf = j; p.n = n; if (j >= 0) { p.rm = h.r; p.sm = h.s; p.g = h.g; this.setM(p, M[j]); } else p.g = 1e30;
      }
      return this.regroup(false);
    }
    /* from the matching place on the target to the point */
    apart(p, X) { const f = this.S.F[p.sf], m = this.M.F[p.mf], d = [0, 0, 0]; for (let i = 0; i < p.Ns.length; i++) for (let k = 0; k < 3; k++) d[k] += p.Ns[i] * X[3 * f.nodes[i] + k]; for (let i = 0; i < p.Nm.length; i++) for (let k = 0; k < 3; k++) d[k] -= p.Nm[i] * X[3 * m.nodes[i] + k]; return d; }
    gap(p, u) { if (this.large && !this.ground) return p.g; const d = this.rel(p, u); return p.g + p.n[0] * d[0] + p.n[1] * d[1] + p.n[2] * d[2]; }
    /* o: {K: want stiffness, ramp} ; returns {changes, closed} */
    eval(u, u0, o, cb) {
      const ramp = o.ramp == null ? 1 : o.ramp, sys = this.sys; let changes = 0, closed = 0, worst = 0, reach = -Infinity;
      /* a loose part above its seat: the very first step pulls the nearest points shut, so the part lands instead of flying off */
      if (o.prime && !this.keep) { let low = Infinity; const gs = this.P.filter((p) => p.pr).map((p) => (p.gc = this.gap(p, u) + p.g0)); for (const g of gs) low = Math.min(low, g); if (low > 0 && low < 1e20) reach = low + 0.02 * this.S.h; }
      this.sets.forEach((set, si) => {
        const m = set.m, fe = new Float64Array(m), Ke = o.K ? new Float64Array(m * m) : null; let Ka = null;
        for (let e = 0; e < set.ne; e++) {
          const q = set.pairs[e]; if (!q.pts.length) continue; let any = false, anti = false; fe.fill(0); if (Ke) Ke.fill(0); const nn = q.nn;
          for (const p of q.pts) {
            const kn = p.kn, n = p.n, ns = p.Ns.length;
            if (this.tie) { // tied while turning: distance to the matching place on the target, carried along its normal
              any = true; const f = this.S.F[p.sf], mm = this.M.F[p.mf], d = this.apart(p, this.Xc); for (let k = 0; k < 3; k++) d[k] -= p.arm[k];
              const B = this.blocks(p, q), s = kn * p.w; for (let i = 0; i < nn; i++) for (let b = 0; b < 3; b++) { let v = 0; for (let k = 0; k < 3; k++) v += B[9 * i + 3 * k + b] * d[k]; fe[3 * i + b] += s * v; } if (Ke) this.addB(Ke, m, nn, B, [s, 0, 0, 0, s, 0, 0, 0, s]);
              p.p = -kn * V.dot(d, n); p.t = [0, 1, 2].map((k) => kn * d[k] + p.p * n[k]); p.st = 3; closed++;
              if (q.rot) { if (Ke) this.addRot(Ke, m, p, q); const R = this.rotRows(p, q); if (R) { const t = this.S.F[p.sf].thk || this.S.h, k = (kn * p.w * t * t) / 12, nodes = [...f.nodes, ...mm.nodes], v = [0, 0, 0]; nodes.forEach((i, a) => { const o1 = sys.off[i]; for (let r = 0; r < 3; r++) for (let b = 0; b < 3; b++) { v[r] += R[9 * a + 3 * r + b] * u[o1 + b]; if (sys.nd[i] === 6) v[r] += R[9 * nn + 9 * a + 3 * r + b] * u[o1 + 3 + b]; } }); for (let a = 0; a < nn; a++) for (let b = 0; b < 3; b++) for (let r = 0; r < 3; r++) { fe[3 * a + b] += k * R[9 * a + 3 * r + b] * v[r]; fe[3 * nn + 3 * a + b] += k * R[9 * nn + 9 * a + 3 * r + b] * v[r]; } } }
              continue;
            }
            const start = p.g0 + Math.min(0, p.start) * (ramp - 1), g = this.gap(p, u) + start; p.gc = g; // starting overlap builds up with the load
            let pr = p.lam - kn * g; const pull = g <= reach, on = this.keep || pull || pr >= -1e-9 * kn * this.S.h; const was = p.st;
            if (!on) { p.p = 0; p.t = [0, 0, 0]; p.st = g < this.pin ? 1 : 0; if (was > 1) changes++; continue; }
            any = true; closed++; if (!this.keep && !pull && pr < 0) pr = 0; p.p = pr; if (-g > worst) worst = -g;
            let kt = kn * this.ktf, t = null, st = 3, slip = null; const D = [0, 0, 0, 0, 0, 0, 0, 0, 0];
            if (kt) {
              const d = this.rel(p, u, u0), dn = V.dot(d, n), t0n = V.dot(p.t0, n); t = [0, 1, 2].map((k) => p.t0[k] - t0n * n[k] + kt * (d[k] - dn * n[k]));
              if (this.type === 'frictional') { const lim = this.mu * Math.max(0, pr), a = V.len(t); p.trial = a; if (a > lim) { st = 2; slip = a > 0 ? V.mul(t, 1 / a) : [0, 0, 0]; t = V.mul(slip, lim); p.ds = (a - lim) / kt; if (Ke) for (let a1 = 0; a1 < 3; a1++) for (let b = 0; b < 3; b++) D[3 * a1 + b] += ((a > 0 ? lim / a : 0) * kt) * ((a1 === b ? 1 : 0) - n[a1] * n[b] - slip[a1] * slip[b]); } else p.ds = 0; }
              if (st === 3 && Ke) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) D[3 * a + b] += kt * ((a === b ? 1 : 0) - n[a] * n[b]);
            } else { t = [0, 0, 0]; st = this.type === 'nosep' ? 3 : 2; }
            if (was !== st && (was < 2 || this.type === 'frictional')) changes++; p.st = st; p.t = t;
            const w = p.w, F = [-pr * n[0] + t[0], -pr * n[1] + t[1], -pr * n[2] + t[2]];
            for (let i = 0; i < nn; i++) { const b = (i < ns ? p.Ns[i] : -p.Nm[i - ns]) * w; fe[3 * i] += b * F[0]; fe[3 * i + 1] += b * F[1]; fe[3 * i + 2] += b * F[2]; }
            if (Ke) {
              for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) D[3 * a + b] = w * (D[3 * a + b] + kn * n[a] * n[b]); this.addN(Ke, m, p, D);
              if (slip && this.mu) { // sliding resistance follows the pressure: -mu kn s n', split into its symmetric half and the rest
                const c = (-this.mu * kn * w) / 2, Sy = [0, 0, 0, 0, 0, 0, 0, 0, 0], An = [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { Sy[3 * a + b] = c * (slip[a] * n[b] + slip[b] * n[a]); An[3 * a + b] = c * (slip[a] * n[b] - slip[b] * n[a]); }
                if (this.unsym && o.unsym !== false) { this.addN(Ke, m, p, Sy); if (!anti) { anti = true; Ka = new Float64Array(m * m); } this.addN(Ka, m, p, An); }
              }
              if (this.large && pr > 0) this.turn(Ke, m, p, pr * w);
            }
          }
          if (any) cb(si, e, fe, Ke, anti ? Ka : null, set);
        }
      });
      this.worst = worst; return { changes, closed };
    }
    /* the normal turns with the contact side: symmetric half of the pressure stiffness */
    turn(Ke, m, p, pw) {
      const f = this.S.F[p.sf]; if (isLine(f.type)) return; const ns = p.Ns.length, q = {}; at(f, p.r, p.s, this.Xc, q); const D = Array.from(_D.subarray(0, 2 * ns)), n = p.n;
      // d n = -(I - nn')... only the tilt of the facet matters: dn = -sum_a A^a (n . du,a)
      const aa = V.dot(q.a, q.a), ab = V.dot(q.a, q.b), bb = V.dot(q.b, q.b), det = aa * bb - ab * ab || 1, A1 = V.sub(V.mul(q.a, bb / det), V.mul(q.b, ab / det)), A2 = V.sub(V.mul(q.b, aa / det), V.mul(q.a, ab / det));
      const nn = p.pr.nn; // force on node i is -p n B_i ; dF_i = -p B_i dn = p B_i sum_a A^a (n . du_j) N_j,a
      for (let i = 0; i < nn; i++) { const Bi = i < ns ? p.Ns[i] : -p.Nm[i - ns]; if (!Bi) continue; for (let j = 0; j < ns; j++) { const v = [0, 1, 2].map((k) => A1[k] * D[2 * j] + A2[k] * D[2 * j + 1]); for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { const z = 0.5 * pw * Bi * v[a] * n[b]; Ke[(3 * i + a) * m + 3 * j + b] += z; Ke[(3 * j + b) * m + 3 * i + a] += z; } } }
    }
    commit() { for (const p of this.P) { p.t0 = p.st >= 2 && p.t ? p.t.slice() : [0, 0, 0]; if (p.st === 2) p.slide += p.ds || 0; p.st0 = p.st; p.lam0 = p.lam; } }
    revert() { for (const p of this.P) { p.st = p.st0 == null ? 1 : p.st0; p.lam = p.lam0 || 0; } }
    /* carry the pressure over into lam so the overlap can shrink. true = went on, needs more iterations */
    augment(tol) { if (this.keep) return false; let more = false; if (this.worst > tol) { more = true; for (const p of this.P) if (p.st >= 2) p.lam = Math.max(0, p.p); else p.lam = 0; } return more; }
    /* force and moment about the origin that the contact puts on the contact side */
    total() { const F = [0, 0, 0], M = [0, 0, 0], X = this.Xc || this.X, q = {}; for (const p of this.P) { if (!(p.st >= 2)) continue; const f = [0, 1, 2].map((k) => (p.p * p.n[k] - (p.t ? p.t[k] : 0)) * p.w); at(this.S.F[p.sf], p.r, p.s, X, q); const m = V.cross(q.x, f); for (let k = 0; k < 3; k++) { F[k] += f[k]; M[k] += m[k]; } } return { F, M }; }
    /* values from a linear solution */
    linState(u) { for (const p of this.P) { if (p.mf < 0 && !this.ground) continue; if (!this.on(p)) { p.p = 0; p.t = [0, 0, 0]; p.st = 1; p.gc = p.start; continue; } let d; if (p.G && p.g && this.tie) { const q = p.pr, B = this.blocks(p, q), sys = this.sys, nodes = [...this.S.F[p.sf].nodes, ...this.M.F[p.mf].nodes]; d = [0, 0, 0]; nodes.forEach((i, a) => { for (let b = 0; b < Math.min(3, sys.nd[i]); b++) for (let k = 0; k < 3; k++) d[k] += B[9 * a + 3 * k + b] * u[sys.off[i] + b]; }); } else d = this.rel(p, u); const dn = V.dot(d, p.n), kt = p.kn * this.ktf; p.p = -p.kn * dn; p.t = [0, 1, 2].map((k) => kt * (d[k] - dn * p.n[k])); p.st = 3; p.gc = dn; } }
    /* smooth nodal values on the contact side: a plane fitted through the points of each facet, averaged between facets */
    result() {
      const S = this.S.F, byF = new Map(); for (const p of this.P) { if (!byF.has(p.sf)) byF.set(p.sf, []); byF.get(p.sf).push(p); }
      const ix = new Map(), nodes = [], acc = []; const C = { tri3: [[0, 0], [1, 0], [0, 1]], tri6: [[0, 0], [1, 0], [0, 1], [0.5, 0], [0.5, 0.5], [0, 0.5]], quad4: [[-1, -1], [1, -1], [1, 1], [-1, 1]], quad8: [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]], line2: [[-1, 0], [1, 0]], line3: [[-1, 0], [1, 0], [0, 0]], point: [[0, 0]] };
      let top = 0; for (const p of this.P) top = Math.max(top, Math.abs(p.p || 0));
      S.forEach((f, i) => {
        const pts = byF.get(i) || []; for (const a of f.nodes) if (!ix.has(a)) { ix.set(a, nodes.length); nodes.push(a); acc.push({ w: 0, p: 0, g: 0, gw: 0, f: 0, s: 0, st: 0 }); }
        if (!pts.length) return; const fit = (val, over) => { // least squares a + b r + c s
          const M = new Float64Array(9), b = [0, 0, 0]; for (const p of pts) { const q = [1, p.r, isLine(f.type) ? 0 : p.s], v = val(p); for (let x = 0; x < 3; x++) { b[x] += p.w * q[x] * v; for (let y = 0; y < 3; y++) M[3 * x + y] += p.w * q[x] * q[y]; } }
          const tr = M[0]; for (let k = 1; k < 3; k++) M[4 * k] += 1e-6 * tr; let lo = Infinity, hi = -Infinity; for (const p of pts) { const v = val(p); lo = Math.min(lo, v); hi = Math.max(hi, v); } const z = FE.solveDense(M, b, 3), pad = (over || 0) * (hi - lo); return (r, s) => Math.max(lo - pad, Math.min(hi + pad, z ? z[0] + z[1] * r + z[2] * s : (lo + hi) / 2)); };
        const near = pts.filter((p) => (p.gc != null ? p.gc : p.start) < 1e20), fp = fit((p) => p.p || 0, 0.35), ff = fit((p) => (p.t ? V.len(p.t) : 0)), fs = fit((p) => p.slide || 0), fg = near.length ? fit((p) => { const g = p.gc != null ? p.gc : p.start; return g < 1e20 ? g : this.pin; }) : () => NaN, st = Math.max(...pts.map((p) => p.st || 0));
        f.nodes.forEach((a, k) => { const A = acc[ix.get(a)], [r, s] = C[f.type][k], w = f.A; A.w += w; let v = fp(r, s); if (!this.keep && v < 0) v = 0; A.p += w * v; A.f += w * Math.max(0, ff(r, s)); A.s += w * Math.max(0, fs(r, s)); const g = fg(r, s); if (g === g) { A.g += w * g; A.gw += w; } A.st = Math.max(A.st, st); });
      });
      const n = nodes.length, o = { nodes: Int32Array.from(nodes), p: new Float64Array(n), gap: new Float64Array(n), status: new Uint8Array(n), fric: new Float64Array(n), slide: new Float64Array(n), type: this.type, max: top };
      acc.forEach((A, i) => { if (A.w) { o.p[i] = A.p / A.w; o.fric[i] = A.f / A.w; o.slide[i] = A.s / A.w; } o.gap[i] = A.gw ? A.g / A.gw : this.pin; o.status[i] = A.st; }); const T = this.total(); o.F = T.F; o.M = T.M; let ar = 0; for (const p of this.P) if (p.st >= 2) ar += p.w; o.area = ar; return o;
    }
  }
  CT._rule = { tri6: (() => { const a = 0.445948490915965, b = 0.091576213509771, wa = 0.111690794839005, wb = 0.054975871827661; return [[a, a, wa], [1 - 2 * a, a, wa], [a, 1 - 2 * a, wa], [b, b, wb], [1 - 2 * b, b, wb], [b, 1 - 2 * b, wb]]; })(), quad8: (() => { const g = Math.sqrt(0.6), o = []; for (const [a, wa] of [[-g, 5 / 9], [0, 8 / 9], [g, 5 / 9]]) for (const [b, wb] of [[-g, 5 / 9], [0, 8 / 9], [g, 5 / 9]]) o.push([a, b, wa * wb]); return o; })() };
  const pt = (sf, r, s, w, mf, rm, sm, n, g) => ({ sf, r, s, w, mf, rm, sm, n, g, g0: 0, adj: 0, start: g, kn: 0, Ns: null, Nm: null, G: null, lam: 0, p: 0, t: null, t0: [0, 0, 0], st: 1, slide: 0, pr: null });
  CT.Contact = Contact;

  /* which side carries the points: never a rigid one if the other isn't; the smaller face when things slide far; otherwise the finer mesh */
  function prepare(sys, c, o) {
    let S = side(sys, c.a), M = side(sys, c.b); if (!S.F.length || !M.F.length) return null;
    const rank = (q) => (q.points ? 0 : q.lines && !q.F[0].flat ? 1 : 2); let swap = false;
    if (S.rigid !== M.rigid) swap = S.rigid; else if (rank(S) !== rank(M)) swap = rank(M) < rank(S); else if (o.large && Math.abs(S.area - M.area) > 0.02 * M.area) swap = M.area < S.area; else swap = M.h < 0.9 * S.h;
    if (swap && !(rank(S) < rank(M))) [S, M] = [M, S];
    const pin = +c.pinball > 0 ? +c.pinball : 0.5 * Math.max(S.h, M.h); return { S, M, pin };
  }

  CT.attach = function (sys, conns) {
    const a = sys.analysis, stat = a.type === 'static', move = stat || (a.type === 'transient' && !!sys.ctx.nlContact), prev = a.from && sys.ctx.results && sys.ctx.results[a.from], last = prev && prev.sets && prev.sets[prev.sets.length - 1];
    for (const c of conns) {
      if (sys._mpc && sys._mpc.has(c.id)) continue; const t0 = c.type || 'bonded', p = prepare(sys, c, { large: sys.large }); if (!p) { sys.warn(`“${c.name}” has nothing picked on one side, so it was skipped.`); continue; }
      const always = t0 === 'bonded' || t0 === 'nosep', nl = move && (!always || sys.large); let type = t0; if (!nl && !always) type = t0 === 'frictionless' ? 'nosep' : 'bonded';
      const C = new Contact(sys, c, p.S, p.M, { type, mu: +c.mu || 0, nl, large: nl && sys.large, pin: p.pin, kf: always ? 100 : 10 }); C.was = t0; C.seed();
      if (!C.P.some((q) => q.mf >= 0)) { const far = closestGap(sys, p); sys.warn(`“${c.name}” joins nothing: the two sides are ${far == null ? 'too far apart' : far.toPrecision(3) + ' m apart'} and the pinball radius is ${p.pin.toPrecision(3)} m. Give it a larger pinball radius${nl ? ' if they should start close to each other' : ''}.`); if (!nl) continue; }
      if (!nl && !always) { // a linear analysis can only keep what touches now, or what touched in the static run it starts from
        const R = last && last.contact && last.contact[c.id], on = R ? new Set(Array.from(R.nodes).filter((_, i) => R.status[i] >= 2)) : null; let n = 0; C.keep = false; C.tie = false;
        for (const q of C.P) { q.closed = R ? Array.from(C.S.F[q.sf].nodes).some((i) => on.has(i)) || Array.from(q.mf >= 0 ? C.M.F[q.mf].nodes : []).some((i) => on.has(i)) : q.start <= 1e-3 * C.S.h; if (q.closed) n++; } C.on = (q) => q.closed; C.ktf = type === 'bonded' ? 1 : 0;
        if (!n) sys.warn(`“${c.name}” is open, so it does nothing in this analysis.`);
      }
      (nl ? sys.contacts : sys.linContacts).push(C); C.begin();
    }
    for (const g of sys.ground) { // compression-only supports: contact with a rigid mirror of the face
      const S = side(sys, g.l.scope), C = new Contact(sys, { id: g.l.id, name: g.l.name, kn: +g.l.stiff || 1 }, S, null, { type: 'frictionless', mu: 0, nl: true, large: false, pin: 1e30, ground: true, kf: 10 }); C.seed(); C.begin(); g.C = C; sys.owners[g.l.id].C = C; sys.contacts.push(C);
    }
  };
  function closestGap(sys, p) { const X = sys.X, t = new BVH(p.M.F.length, fbox(p.M.F, X, 0)); let best = null; const q = {}; let reach = 4 * p.pin; for (let k = 0; k < 8 && best == null; k++, reach *= 4) for (let i = 0; i < p.S.F.length; i += Math.max(1, Math.floor(p.S.F.length / 60))) { const f = p.S.F[i]; at(f, ...MID[f.type], X, q); const x = q.x; t.query(x.map((v) => v - reach), x.map((v) => v + reach), (j) => { const c = closest(p.M.F[j], x, X); if (c.d <= reach && (best == null || c.d < best)) best = c.d; }); } return best; }

  /* bonded by equations: every node of the contact side follows the place on the target it sits on */
  FE.CONN.contact = function (sys, c, eqn) {
    if (c.form !== 'mpc') return; if (c.type !== 'bonded') return void sys.warn(`“${c.name}”: the MPC formulation only ties parts together, so penalty was used instead.`);
    /* runs before dofs are numbered: only coordinates are needed */
    const nd = (i) => sys.ndOf(i), S0 = { ...sys, X: sys.mesh.X, warn: sys.warn }; Object.setPrototypeOf(S0, Object.getPrototypeOf(sys)); const p = prepare(S0, c, {}); if (!p) return; const X = sys.mesh.X, C = new Contact(S0, c, p.S, p.M, { type: 'bonded', pin: p.pin }); C.bvh = new BVH(p.M.F.length, fbox(p.M.F, X, 0));
    const seen = new Set(), taken = (sys._mpcSlaves = sys._mpcSlaves || new Set()); let n = 0; sys._mpc = sys._mpc || new Set(); sys._mpc.add(c.id); sys.owners[c.id] = { joint: true, B: -1 };
    for (const f of p.S.F) for (const i of f.nodes) {
      if (seen.has(i)) continue; seen.add(i); if (taken.has(i)) continue; const x = sys.xOf(i), h = C.nearest(x, p.pin, X); if (!h) continue; taken.add(i); n++; const m = p.M.F[h.j]; fshape(m.type, h.r, h.s, _N, _D); const Nm = Array.from(_N.subarray(0, m.nodes.length)), q = { rm: h.r, sm: h.s, n: h.n, g: h.g, G: null, Ns: [1], Nm }; C.lever(q, m); const B = C.blocks(q, { nn: 1 + m.nodes.length }), full = nd(m.nodes[0]) === 6;
      for (let a = 0; a < Math.min(3, nd(i)); a++) { const T = [[i, a, 1]]; m.nodes.forEach((k, j) => { for (let b = 0; b < 3; b++) { const v = B[9 * (1 + j) + 3 * a + b]; if (Math.abs(v) > 1e-14) T.push([k, b, v]); } }); eqn(T, null, null, [i, a]); }
      if (nd(i) === 6) for (let a = 0; a < 3; a++) { const T = []; if (full) { T.push([i, 3 + a, 1]); m.nodes.forEach((k, j) => { if (Math.abs(Nm[j]) > 1e-14) T.push([k, 3 + a, -Nm[j]]); }); eqn(T, null, null, [i, 3 + a]); } else if (!isLine(m.type) && m.type !== 'point') { if (a === 2) continue; const t = a ? V.cross(h.n, V.perp(h.n)) : V.perp(h.n); for (let b = 0; b < 3; b++) if (Math.abs(t[b]) > 1e-12) T.push([i, 3 + b, t[b]]); m.nodes.forEach((k, j) => { for (let b = 0; b < 3; b++) { let v = 0; for (let e = 0; e < 3; e++) v += t[e] * q.G[9 * j + 3 * e + b]; if (Math.abs(v) > 1e-14) T.push([k, b, -v]); } }); eqn(T, null, null); } }
    }
    if (!n) sys.warn(`“${c.name}” joins nothing: the sides are farther apart than the pinball radius.`);
  };

  /* ================================================================ finding touching faces from geometry */
  CT.detect = function (geom, tol) {
    const parts = (geom.parts || []).filter((p) => p), out = [], box = (p) => p.bbox || [0, 0, 0, 0, 0, 0], diag = (p) => { const b = box(p); return Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]); };
    const surf = parts.map((p) => (p.T && p.T.length ? faceTris(p) : null));
    for (let a = 0; a < parts.length; a++) for (let b = a + 1; b < parts.length; b++) {
      const A = parts[a], B = parts[b], t = tol > 0 ? tol : Math.max(1e-7, 0.004 * Math.min(diag(A), diag(B))), ba = box(A), bb = box(B); if ([0, 1, 2].some((k) => ba[k] > bb[k + 3] + t || bb[k] > ba[k + 3] + t)) continue;
      const found = [];
      if (surf[a] && surf[b]) for (const f of A.faces) { const Fa = surf[a].get(f.id); if (!Fa) continue; for (const g of B.faces) { const Fb = surf[b].get(g.id); if (!Fb || [0, 1, 2].some((k) => Fa.box[k] > Fb.box[k + 3] + t || Fb.box[k] > Fa.box[k + 3] + t)) continue; const d = facesTouch(A, B, f, g, Fa, Fb, t); if (d != null) found.push([f.id, g.id, d]); } }
      if (found.length) { const ua = [...new Set(found.map((q) => q[0]))], ub = [...new Set(found.map((q) => q[1]))]; out.push({ a: { kind: 'face', items: ua.map((i) => [A.id, i]) }, b: { kind: 'face', items: ub.map((i) => [B.id, i]) }, partA: A.id, partB: B.id, gap: Math.min(...found.map((q) => q[2])) }); continue; }
      /* sheets and frames: an edge or a corner that meets the other part */
      for (const [P, Q, Sq, swap] of [[A, B, surf[b], false], [B, A, surf[a], true]]) {
        if (P.kind === 'solid') continue; const hits = [];
        if (P.kind === 'surface') for (const e of P.edges || []) { const pts = resample(e.P, 9); let best = null;
          if (Sq) for (const g of Q.faces) { const F = Sq.get(g.id); if (!F) continue; let worst = 0, n = 0; for (const x of pts) { const d = F.dist(x, t * 1.01); if (d <= t) { n++; worst = Math.max(worst, d); } } if (n >= pts.length * 0.6 && (!best || worst < best[1])) best = ['face', worst, g.id]; }
          for (const g of Q.kind === 'solid' ? [] : Q.edges || []) { let worst = 0, n = 0; for (const x of pts) { const d = distPoly(x, g.P); if (d <= t) { n++; worst = Math.max(worst, d); } } if (n >= pts.length * 0.6 && (!best || worst <= best[1])) best = ['edge', worst, g.id]; }
          if (best) hits.push(['edge', e.id, ...best]); }
        else for (const v of P.verts || []) { let best = null; for (const w of Q.kind === 'line' ? Q.verts || [] : []) { const d = V.len(V.sub(v.p, w.p)); if (d <= t && (!best || d < best[1])) best = ['vertex', d, w.id]; } if (Sq) for (const g of Q.faces) { const F = Sq.get(g.id), d = F ? F.dist(v.p, t * 1.01) : Infinity; if (d <= t && (!best || d < best[1])) best = ['face', d, g.id]; } if (best) hits.push(['vertex', v.id, ...best]); }
        if (hits.length) { for (const kind of new Set(hits.map((h) => h[2]))) { const H = hits.filter((h) => h[2] === kind), a1 = { kind: H[0][0], items: H.map((h) => [P.id, h[1]]) }, b1 = { kind, items: [...new Set(H.map((h) => h[4]))].map((i) => [Q.id, i]) }; out.push(swap ? { a: b1, b: a1, partA: Q.id, partB: P.id, gap: Math.min(...H.map((h) => h[3])) } : { a: a1, b: b1, partA: P.id, partB: Q.id, gap: Math.min(...H.map((h) => h[3])) }); } break; }
      }
    }
    return out;
  };
  /* triangles by face with a tree for distance questions */
  function faceTris(p) {
    const M = new Map(); for (let i = 0; i < p.T.length / 3; i++) { const f = p.TF ? p.TF[i] : 0; if (!M.has(f)) M.set(f, []); M.get(f).push(i); }
    for (const [f, list] of M) {
      const box6 = [1e300, 1e300, 1e300, -1e300, -1e300, -1e300], P = (i, k) => { const q = 3 * p.T[3 * list[i] + k]; return [p.V[q], p.V[q + 1], p.V[q + 2]]; };
      const tri = list.map((_, i) => { const t = [P(i, 0), P(i, 1), P(i, 2)]; for (const v of t) for (let k = 0; k < 3; k++) { box6[k] = Math.min(box6[k], v[k]); box6[k + 3] = Math.max(box6[k + 3], v[k]); } return t; });
      const tree = new BVH(tri.length, (i, o) => { for (let k = 0; k < 3; k++) { o[k] = Math.min(tri[i][0][k], tri[i][1][k], tri[i][2][k]); o[k + 3] = Math.max(tri[i][0][k], tri[i][1][k], tri[i][2][k]); } });
      const O = { tri, box: box6, dist(x, reach, nOut) { let best = Infinity; tree.query(x.map((v) => v - reach), x.map((v) => v + reach), (i) => { const d = distTri(x, tri[i]); if (d < best) { best = d; if (nOut) nOut.i = i; } }); return best; }, normal: (i) => V.unit(V.cross(V.sub(tri[i][1], tri[i][0]), V.sub(tri[i][2], tri[i][0]))) };
      /* evenly spread sample points */
      O.samples = (n) => { const ar = tri.map((t) => V.len(V.cross(V.sub(t[1], t[0]), V.sub(t[2], t[0]))) / 2), tot = ar.reduce((a, b) => a + b, 0) || 1, out = []; let carry = 0.5; tri.forEach((t, i) => { const want = (ar[i] / tot) * n + carry, k = Math.floor(want); carry = want - k; for (let q = 0; q < k; q++) { const u = (0.5 + 0.754877666 * (out.length + 1)) % 1, v = (0.5 + 0.569840291 * (out.length + 1)) % 1, r = Math.sqrt(u), a = 1 - r, b = v * r, c = r - b; out.push([[0, 1, 2].map((k1) => a * t[0][k1] + b * t[1][k1] + c * t[2][k1]), i]); } }); return out; };
      M.set(f, O);
    }
    return M;
  }
  function facesTouch(A, B, f, g, Fa, Fb, t) {
    const sheet = A.kind === 'surface' || B.kind === 'surface';
    if (f.type === 'cylinder' && g.type === 'cylinder' && f.axis && g.axis && f.r && g.r) { // a pin in a hole: compare axes, not triangles
      const d = V.unit(f.axis.d), e = V.unit(g.axis.d); if (Math.abs(V.dot(d, e)) < 0.9995) return null; const w = V.sub(g.axis.o, f.axis.o), off = V.len(V.sub(w, V.mul(d, V.dot(w, d)))), dr = Math.abs(f.r - g.r); if (off + dr > Math.max(t, 0.004 * f.r)) return null;
      const span = (F, o) => { let lo = Infinity, hi = -Infinity; for (const q of F.tri) for (const v of q) { const s = V.dot(V.sub(v, o), d); lo = Math.min(lo, s); hi = Math.max(hi, s); } return [lo, hi]; }, [a0, a1] = span(Fa, f.axis.o), [b0, b1] = span(Fb, f.axis.o), over = Math.min(a1, b1) - Math.max(a0, b0); if (over < 0.02 * Math.min(a1 - a0, b1 - b0) || over <= 0) return null;
      const out = (F, a) => { const T = F.tri[0], n = F.normal(0), c = V.mul(V.add(V.add(T[0], T[1]), T[2]), 1 / 3), v = V.sub(c, a.o); return V.dot(n, V.sub(v, V.mul(d, V.dot(v, d)))) > 0; }; if (!sheet && out(Fa, f.axis) === out(Fb, g.axis)) return null; return Math.max(0, dr - off);
    }
    if (f.type === 'plane' && g.type === 'plane' && f.n && g.n) { const c = V.dot(V.unit(f.n), V.unit(g.n)); if (sheet ? Math.abs(c) < 0.999 : c > -0.999) return null; }
    let best = null; for (const [P, Q] of [[Fa, Fb], [Fb, Fa]]) { const S = P.samples(160); let n = 0, gap = Infinity; for (const [x, i] of S) { const w = {}, d = Q.dist(x, t * 1.01, w); if (d > t) continue; const c = V.dot(P.normal(i), Q.normal(w.i)); if (sheet ? Math.abs(c) < 0.8 : c > -0.8) continue; n++; gap = Math.min(gap, d); } if (n >= Math.max(2, 0.015 * S.length) && (best == null || gap < best)) best = gap; } return best;
  }
  function distTri(p, [a, b, c]) { // closest point on a triangle by regions
    const ab = V.sub(b, a), ac = V.sub(c, a), ap = V.sub(p, a), d1 = V.dot(ab, ap), d2 = V.dot(ac, ap); if (d1 <= 0 && d2 <= 0) return V.len(ap);
    const bp = V.sub(p, b), d3 = V.dot(ab, bp), d4 = V.dot(ac, bp); if (d3 >= 0 && d4 <= d3) return V.len(bp); const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return V.len(V.sub(ap, V.mul(ab, v))); }
    const cp = V.sub(p, c), d5 = V.dot(ab, cp), d6 = V.dot(ac, cp); if (d6 >= 0 && d5 <= d6) return V.len(cp); const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return V.len(V.sub(ap, V.mul(ac, w))); }
    const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return V.len(V.sub(bp, V.mul(V.sub(c, b), w))); }
    const n = V.cross(ab, ac); return Math.abs(V.dot(ap, n)) / (V.len(n) || 1);
  }
  const distPoly = (x, P) => { let b = Infinity; for (let i = 0; i + 5 < P.length; i += 3) { const a = [P[i], P[i + 1], P[i + 2]], d = V.sub([P[i + 3], P[i + 4], P[i + 5]], a), t = Math.max(0, Math.min(1, V.dot(V.sub(x, a), d) / (V.dot(d, d) || 1))); b = Math.min(b, V.len(V.sub(x, V.add(a, V.mul(d, t))))); } return b; };
  function resample(P, n) { const L = [0]; for (let i = 3; i < P.length; i += 3) L.push(L[L.length - 1] + Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2], P[i + 2] - P[i - 1])); const tot = L[L.length - 1], out = []; for (let k = 0; k < n; k++) { const s = (tot * (k + 0.5)) / n; let i = 0; while (i < L.length - 2 && L[i + 1] < s) i++; const t = (s - L[i]) / (L[i + 1] - L[i] || 1); out.push([0, 1, 2].map((c) => P[3 * i + c] * (1 - t) + P[3 * i + 3 + c] * t)); } return out; }

  /* ================================================================ heat across a contact
     -> [{ne, m, conn:Int32Array(ne*m) nodes, K:Float64Array(ne*m*m), ids:[contact id]}]  K = conductance (W/K), rows sum to zero */
  CT.thermalPairs = function (doc, geom, mesh, opts) {
    const conns = (doc.connections || []).filter((c) => c.kind === 'contact' && !c.off && !FE.empty(doc, c.a) && !FE.empty(doc, c.b)); if (!conns.length) return [];
    const sys = thermalSys(doc, geom, mesh), by = new Map(), warnings = (opts && opts.warnings) || [];
    for (const c of conns) {
      const p = prepare(sys, c, {}); if (!p) continue; const C = new Contact(sys, c, p.S, p.M, { type: 'bonded', pin: p.pin }); C.tie = false; C.seed(); let n = 0;
      const kOf = (f) => { const m = f.b.mat, q = TR.mat && TR.mat.at ? TR.mat.at(m, m.Tref || 295.15) : m; return +q.k || 1; }, always = ['bonded', 'nosep'].includes(c.type);
      for (const q of C.pairs.values()) { const f = p.S.F[q.sf], m = p.M.F[q.mf], nodes = [...f.nodes, ...m.nodes], k = nodes.length, K = new Float64Array(k * k), h = +c.tcc > 0 ? +c.tcc : (100 * Math.min(kOf(f), kOf(m))) / Math.max(1e-9, Math.min(f.h, m.h)); let any = false;
        for (const x of q.pts) { if (!always && x.start > 1e-3 * p.S.h) continue; any = true; const B = [...x.Ns, ...Array.from(x.Nm, (v) => -v)], w = h * x.w; for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) K[i * k + j] += w * B[i] * B[j]; }
        if (any) { n++; if (!by.has(k)) by.set(k, []); by.get(k).push([nodes, K, c.id]); } }
      if (!n) warnings.push(`“${c.name}” passes no heat because the sides don’t touch.`);
    }
    return [...by].map(([m, L]) => { const conn = new Int32Array(m * L.length), K = new Float64Array(m * m * L.length); L.forEach((q, e) => { conn.set(q[0], e * m); K.set(q[1], e * m * m); }); return { ne: L.length, m, conn, K, ids: L.map((q) => q[2]) }; });
  };
  /* just enough of a system for the search routines */
  function thermalSys(doc, geom, mesh) {
    const blocks = []; const partIdx = new Int32Array(mesh.nn).fill(-1), list = [];
    for (const b of mesh.blocks) { const part = doc.parts.find((p) => p.id === b.part), mat = part && !part.suppressed && doc.materials.find((m) => m.id === part.mat); if (!mat) continue; const E = TR.ET[b.type], flat = b.flat || (E.dim === 2 && !E.shell ? (part.flat && part.flat !== 'shell' ? part.flat : 'pstress') : undefined); if (!list.includes(b.part)) list.push(b.part); b.conn.forEach((q) => { partIdx[q] = list.indexOf(b.part); }); blocks.push({ type: b.type, E, part, mat, npe: E.npe, ne: b.ne, conn: b.conn, e0: b.e0, rigid: false, o: { flat, th: flat === 'axi' || flat === 'pstrain' ? 1 : E.dim === 2 ? part.thick || 1 : undefined } }); }
    return { doc, geom, mesh, X: mesh.X, nn: mesh.nn, blocks, partIdx, partList: list, nd: new Uint8Array(mesh.nn).fill(3), off: Int32Array.from({ length: mesh.nn + 1 }, (_, i) => 3 * i), warn() {}, large: false };
  }
})();
