/* Cribwork topology optimization: where should the material stay?
   Compliance minimisation with penalised densities (SIMP): density filter, smoothed-step projection, optimality-criteria update.
   Works on any solid or 2D mesh through the same constrained system the static solver uses.
   TR.topo.surface(mesh, dens, cut) turns the density field into a closed, smoothed triangle surface for STL export or re-import. */
(function () {
  'use strict';
  const TR = globalThis.TR, TP = (TR.topo = {});
  TR.solvers = TR.solvers || {};

  /* ================= closed surface of the kept material ================= */
  /* Splits every solid into tets by the smallest-node rule: the apex is the element's lowest node number and every quad face is cut
     from its lowest node. Neighbours then agree on every shared face without talking to each other. */
  function toTets(mesh, each) {
    for (const b of mesh.blocks) {
      const E = TR.ET[b.type]; if (E.dim !== 3) continue;
      const tet = E.nc === 4, faces = E.faces.map((f) => f.slice(0, f.length === 6 || f.length === 3 ? 3 : 4));
      for (let e = 0; e < b.ne; e++) {
        const q = e * E.npe, c = b.conn;
        if (tet) { each(c[q], c[q + 1], c[q + 2], c[q + 3], b.e0 + e); continue; }
        let a = c[q]; for (let i = 1; i < E.nc; i++) if (c[q + i] < a) a = c[q + i];
        for (const f of faces) {
          const n = f.map((i) => c[q + i]); if (n.includes(a)) continue;
          /* faces point out, so (apex, face reversed) has positive volume when taken as apex, n0, n1, n2 with the apex behind */
          splitFace(n, (x, y, z) => each(a, x, y, z, b.e0 + e));
        }
      }
    }
  }
  function splitFace(n, tri) {
    if (n.length === 3) return tri(n[0], n[1], n[2]);
    let k = 0; for (let i = 1; i < 4; i++) if (n[i] < n[k]) k = i;
    tri(n[k], n[(k + 1) % 4], n[(k + 2) % 4]); tri(n[k], n[(k + 2) % 4], n[(k + 3) % 4]);
  }
  TP.nodal = function (mesh, dens) { // volume-weighted corner-node density
    const v = new Float64Array(mesh.nn), w = new Float64Array(mesh.nn), X = mesh.X;
    toTets(mesh, (a, b, c, d, e) => {
      const p = 3 * a, q = 3 * b, r = 3 * c, s = 3 * d, ax = X[q] - X[p], ay = X[q + 1] - X[p + 1], az = X[q + 2] - X[p + 2], bx = X[r] - X[p], by = X[r + 1] - X[p + 1], bz = X[r + 2] - X[p + 2], cx = X[s] - X[p], cy = X[s + 1] - X[p + 1], cz = X[s + 2] - X[p + 2];
      const V = Math.abs(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      for (const n of [a, b, c, d]) { v[n] += V * dens[e]; w[n] += V; }
    });
    for (let i = 0; i < v.length; i++) v[i] = w[i] ? v[i] / w[i] : 0;
    return v;
  };
  TP.surface = function (mesh, dens, cut, o) {
    o = o || {}; cut = cut == null ? 0.5 : cut;
    const X = mesh.X, nn = mesh.nn, rho = TP.nodal(mesh, dens), f = rho.map((v) => { const d = v - cut; return Math.abs(d) < 1e-9 ? 1e-9 : d; });
    const P = [], tri = [], node = new Map(), edge = new Map(), kind = []; // kind: 0 free, 1 on the original skin (cut), 2 original corner node
    const atNode = (i) => { let k = node.get(i); if (k === undefined) { k = P.length / 3; node.set(i, k); P.push(X[3 * i], X[3 * i + 1], X[3 * i + 2]); kind.push(2); } return k; };
    const atEdge = (i, j) => {
      const a = Math.min(i, j), b = Math.max(i, j), key = a * nn + b; let k = edge.get(key);
      if (k === undefined) { const t = Math.min(0.96, Math.max(0.04, f[a] / (f[a] - f[b]))); k = P.length / 3; edge.set(key, k); for (let d = 0; d < 3; d++) P.push(X[3 * a + d] + t * (X[3 * b + d] - X[3 * a + d])); kind.push(0); }
      return k;
    };
    const add = (a, b, c) => { if (a !== b && b !== c && c !== a) tri.push(a, b, c); };
    const vol6 = (a, b, c, d) => { const p = 3 * a, q = 3 * b, r = 3 * c, s = 3 * d, ax = X[q] - X[p], ay = X[q + 1] - X[p + 1], az = X[q + 2] - X[p + 2], bx = X[r] - X[p], by = X[r + 1] - X[p + 1], bz = X[r + 2] - X[p + 2], cx = X[s] - X[p], cy = X[s + 1] - X[p + 1], cz = X[s + 2] - X[p + 2]; return ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx); };
    toTets(mesh, (a, b, c, d) => {
      const n = f[a] > 0 ? 1 : 0, m = n + (f[b] > 0) + (f[c] > 0) + (f[d] > 0);
      if (m === 0 || m === 4) return;
      if (vol6(a, b, c, d) < 0) { const t = c; c = d; d = t; }
      /* even permutations bring the inside corners to the front and keep the orientation */
      const v = [a, b, c, d], perm = m === 2 ? [[0, 1, 2, 3], [0, 2, 3, 1], [0, 3, 1, 2], [1, 2, 0, 3], [1, 3, 2, 0], [2, 3, 0, 1]].find((p) => f[v[p[0]]] > 0 && f[v[p[1]]] > 0) : [[0, 1, 2, 3], [1, 0, 3, 2], [2, 0, 1, 3], [3, 0, 2, 1]].find((p) => (f[v[p[0]]] > 0) === (m === 1)), [i, j, k, l] = perm.map((q) => v[q]);
      if (m === 1) add(atEdge(i, j), atEdge(i, k), atEdge(i, l));
      else if (m === 3) add(atEdge(i, j), atEdge(i, l), atEdge(i, k));
      else { const p = atEdge(i, k), q = atEdge(i, l), r = atEdge(j, l), s = atEdge(j, k); add(p, q, r); add(p, r, s); }
    });
    /* original skin, clipped to the kept side */
    const seen = new Map();
    for (const b of mesh.blocks) {
      const E = TR.ET[b.type]; if (E.dim !== 3) continue;
      for (let e = 0; e < b.ne; e++) for (const fc of E.faces) {
        const n = fc.slice(0, fc.length === 6 || fc.length === 3 ? 3 : 4).map((i) => b.conn[e * E.npe + i]), key = n.slice().sort((p, q) => p - q).join();
        if (seen.has(key)) seen.set(key, null); else seen.set(key, n);
      }
    }
    const skinN = new Map(), rim = new Map(); // skin normals met at a cut vertex; rim neighbours along the skin
    const note = (k, nx) => { if (kind[k] === 0) kind[k] = 1; if (kind[k] !== 1) return; let l = skinN.get(k); if (!l) skinN.set(k, (l = [])); if (!l.some((q) => Math.abs(q[0] * nx[0] + q[1] * nx[1] + q[2] * nx[2]) > 0.999)) l.push(nx); };
    for (const n of seen.values()) if (n) splitFace(n, (a, b, c) => {
      const v = [a, b, c], poly = [];
      for (let i = 0; i < 3; i++) { const p = v[i], q = v[(i + 1) % 3]; if (f[p] > 0) poly.push(atNode(p)); if (f[p] > 0 !== f[q] > 0) poly.push(atEdge(p, q)); }
      if (poly.length < 3) return;
      const u = [0, 1, 2].map((d) => X[3 * b + d] - X[3 * a + d]), w = [0, 1, 2].map((d) => X[3 * c + d] - X[3 * a + d]), nx = TR.v3.unit(TR.v3.cross(u, w)), cuts = poly.filter((k) => kind[k] !== 2);
      for (const k of cuts) note(k, nx);
      if (cuts.length === 2) for (const [p, q] of [cuts, [cuts[1], cuts[0]]]) { let l = rim.get(p); if (!l) rim.set(p, (l = new Set())); l.add(q); }
      for (let i = 1; i + 1 < poly.length; i++) add(poly[0], poly[i], poly[i + 1]);
    });
    let V = Float64Array.from(P), T = tri;
    if (!T.length) return { V: new Float64Array(0), T: new Uint32Array(0), vol: 0, area: 0, closed: true, pieces: 0 };
    /* throw away loose crumbs */
    const nv = V.length / 3, up = Int32Array.from({ length: nv }, (_, i) => i), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (let t = 0; t < T.length; t += 3) { const r = root(T[t]); up[root(T[t + 1])] = r; up[root(T[t + 2])] = r; }
    const vols = new Map(), tv = (t) => { const p = 3 * T[t], q = 3 * T[t + 1], r = 3 * T[t + 2]; return (V[p] * (V[q + 1] * V[r + 2] - V[q + 2] * V[r + 1]) - V[p + 1] * (V[q] * V[r + 2] - V[q + 2] * V[r]) + V[p + 2] * (V[q] * V[r + 1] - V[q + 1] * V[r])) / 6; };
    for (let t = 0; t < T.length; t += 3) { const r = root(T[t]); vols.set(r, (vols.get(r) || 0) + tv(t)); }
    const biggest = Math.max(...[...vols.values()].map(Math.abs)), keep = new Set([...vols].filter(([, v]) => Math.abs(v) >= (o.crumb == null ? 0.02 : o.crumb) * biggest).map(([r]) => r));
    { const t2 = []; for (let t = 0; t < T.length; t += 3) if (keep.has(root(T[t]))) t2.push(T[t], T[t + 1], T[t + 2]); T = t2; }
    /* two-pass smoothing that doesn't shrink: cut vertices move freely, those on the old skin slide in it, old corners stay */
    const nb = Array.from({ length: nv }, () => new Set());
    for (let t = 0; t < T.length; t += 3) for (let i = 0; i < 3; i++) { const a = T[t + i], b = T[t + ((i + 1) % 3)]; nb[a].add(b); nb[b].add(a); }
    const iters = o.smooth == null ? 25 : o.smooth, free = [];
    for (let i = 0; i < nv; i++) if (nb[i].size && kind[i] !== 2) { const N = skinN.get(i) || []; if (N.length > 2) continue; const r = kind[i] === 1 ? rim.get(i) : null; const l = r && r.size ? [...r] : kind[i] === 1 ? null : [...nb[i]]; if (l) free.push([i, l, N]); }
    for (let it = 0; it < iters; it++) for (const s of [0.5, -0.53]) {
      const dV = new Float64Array(3 * free.length);
      free.forEach(([i, l], k) => { for (let d = 0; d < 3; d++) { let m = 0; for (const j of l) m += V[3 * j + d]; dV[3 * k + d] = s * (m / l.length - V[3 * i + d]); } });
      free.forEach(([i, , N], k) => {
        let v = [dV[3 * k], dV[3 * k + 1], dV[3 * k + 2]];
        if (N.length === 1) { const g = TR.v3.dot(v, N[0]); v = TR.v3.sub(v, TR.v3.mul(N[0], g)); } else if (N.length === 2) { const t = TR.v3.unit(TR.v3.cross(N[0], N[1])); v = TR.v3.mul(t, TR.v3.dot(v, t)); }
        for (let d = 0; d < 3; d++) V[3 * i + d] += v[d];
      });
    }
    /* compact */
    const map = new Int32Array(nv).fill(-1), V2 = []; let c = 0;
    for (let t = 0; t < T.length; t++) { const i = T[t]; if (map[i] < 0) { map[i] = c++; V2.push(V[3 * i], V[3 * i + 1], V[3 * i + 2]); } T[t] = map[i]; }
    V = Float64Array.from(V2);
    let vol = 0, area = 0; const he = new Map();
    for (let t = 0; t < T.length; t += 3) {
      vol += tv(t); const p = 3 * T[t], q = 3 * T[t + 1], r = 3 * T[t + 2];
      area += TR.v3.len(TR.v3.cross([V[q] - V[p], V[q + 1] - V[p + 1], V[q + 2] - V[p + 2]], [V[r] - V[p], V[r + 1] - V[p + 1], V[r + 2] - V[p + 2]])) / 2;
      for (let i = 0; i < 3; i++) { const a = T[t + i], b = T[t + ((i + 1) % 3)], k = Math.min(a, b) * c + Math.max(a, b); he.set(k, (he.get(k) || 0) + (a < b ? 1 : -1)); }
    }
    let closed = true; for (const v of he.values()) if (v) { closed = false; break; }
    return { V, T: Uint32Array.from(T), vol, area, closed, pieces: keep.size };
  };

  /* ================= compliance minimisation ================= */
  /* cone-weighted neighbours of every element centre within r, weights times volume, in compressed rows.
     mirror {ax, mid}: also gathers around the mirrored point, so the filtered field is symmetric whatever the mesh looks like */
  function neighbours(C, vol, r, mirror) {
    const n = vol.length, lo = [Infinity, Infinity, Infinity]; for (let i = 0; i < 3 * n; i++) if (C[i] < lo[i % 3]) lo[i % 3] = C[i];
    const cell = new Map(), key = (i, j, k) => i + 2048 * (j + 2048 * k), at = (e, d) => Math.floor((C[3 * e + d] - lo[d]) / r) + 1;
    for (let e = 0; e < n; e++) { const k = key(at(e, 0), at(e, 1), at(e, 2)); const l = cell.get(k); if (l) l.push(e); else cell.set(k, [e]); }
    const ptr = new Int32Array(n + 1), idx = [], w = [];
    for (let e = 0; e < n; e++) {
      let s = 0; const s0 = idx.length;
      for (let side = 0; side < (mirror ? 2 : 1); side++) {
      const P = [C[3 * e], C[3 * e + 1], C[3 * e + 2]]; if (side) P[mirror.ax] = 2 * mirror.mid - P[mirror.ax];
      const [a, b, c] = P.map((v, d) => Math.floor((v - lo[d]) / r) + 1);
      for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (let k = c - 1; k <= c + 1; k++) for (const f of cell.get(key(i, j, k)) || []) { const d = Math.hypot(C[3 * f] - P[0], C[3 * f + 1] - P[1], C[3 * f + 2] - P[2]), q = (r - d) * vol[f]; if (q > 0) { idx.push(f); w.push(q); s += q; } }
      }
      for (let k = s0; k < idx.length; k++) w[k] /= s; ptr[e + 1] = idx.length;
    }
    return { ptr, idx: Int32Array.from(idx), w: Float64Array.from(w) };
  }
  TP.neighbours = neighbours;

  /* settings beyond the schema's: set.cases 'separate' treats every load as its own case and adds up the compliances ('together' is the default) */
  TR.solvers.topo = async function (doc, geom, mesh, an, ctx) {
    const t0 = (globalThis.performance ? performance.now() : Date.now()) / 1000, la = TR.la, set = an.set; await la.ready();
    ctx.progress({ phase: 'Setting up', pct: 0.02, text: 'Building the equations' });
    const sys = TR.fe.build(doc, geom, mesh, an, ctx), live = (an.loads || []).filter((l) => l && !l.off), blocks = sys.blocks.filter((b) => b.E.dim > 1 && !b.rigid), log = [];
    if (sys.free.length) TR.fail('This model isn’t held: ' + TR.fe.sayFree(sys, sys.free) + '.', 'Add supports before optimizing.');
    if (!blocks.length) TR.fail('Topology optimization needs a solid or a flat part.');
    const ne = mesh.blocks.reduce((s, b) => s + b.ne, 0), keep = Math.min(0.95, Math.max(0.05, set.keep || 0.4)), pen = Math.max(1, set.penal || 3), Emin = 1e-6, iters = Math.max(5, set.iters || 60);
    /* centres and volumes; elements outside the design (beams, rigid parts) stay solid */
    const C = new Float64Array(3 * ne), vol = new Float64Array(ne), design = new Uint8Array(ne), X = mesh.X; let V0 = 0;
    for (const b of blocks) { const xe = new Float64Array(3 * b.npe), nc = b.E.nc; for (let e = 0; e < b.ne; e++) { TR.fe.gather(sys.X, b, e, xe); const g = b.e0 + e; vol[g] = Math.abs(TR.el.vol(b.type, xe, b.o)); V0 += vol[g]; design[g] = 1; for (let i = 0; i < nc; i++) for (let d = 0; d < 3; d++) C[3 * g + d] += xe[3 * i + d] / nc; } }
    const list = []; for (let e = 0; e < ne; e++) if (design[e]) list.push(e); const nd = list.length, flat = blocks.every((b) => b.E.dim === 2), hAvg = flat ? Math.sqrt(V0 / nd / (blocks[0].o.th || 1)) : Math.cbrt(V0 / nd);
    const rmin = set.rmin > 0 ? Math.max(set.rmin / 2, 1.2 * hAvg) : 2.5 * hAvg * (blocks.some((b) => b.E.nc === 4 && b.E.dim === 3) ? 1.6 : 1);
    if (set.rmin > 0 && set.rmin / 2 < 1.2 * hAvg) sys.warn('The smallest member size is finer than the mesh can show. Members will be about ' + (2.4 * hAvg * 1000).toPrecision(3) + ' mm or thicker.');
    /* kept solid next to loads and supports */
    const solid = new Uint8Array(ne);
    if (set.exclude !== 'none') {
      const mark = new Uint8Array(mesh.nn); for (const l of live) { if (!l.scope || !TR.schema.load[l.kind]) continue; const s = TR.fe.plain(doc, l.scope); if (!s || s.kind === 'all' || s.kind === 'body') continue; for (const i of TR.mesh.pick(doc, geom, mesh, l.scope).nodes) mark[i] = 1; }
      for (const b of blocks) for (let e = 0; e < b.ne; e++) for (let i = 0; i < b.npe; i++) if (mark[b.conn[e * b.npe + i]]) { solid[b.e0 + e] = 1; break; }
    }
    let Vs = 0; for (const e of list) if (solid[e]) Vs += vol[e]; if (Vs > 0.95 * keep * V0) { if (Vs >= keep * V0) TR.fail('The material kept solid next to loads and supports is already ' + ((100 * Vs) / V0).toFixed(0) + ' percent of the part.', 'Keep more material, use a finer mesh, or set “Keep solid next to” to Nothing.'); sys.warn('Most of the allowed material is used up next to loads and supports.'); }
    let mirror = null; const ax = { x: 0, y: 1, z: 2 }[set.sym];
    if (ax !== undefined) { let p = Infinity, q = -Infinity; for (const b of blocks) for (const i of b.conn) { const v = sys.X[3 * i + ax]; if (v < p) p = v; if (v > q) q = v; } mirror = { ax, mid: (p + q) / 2 }; }

    /* load cases */
    const t = TR.fe.endTime(an), pushers = [...new Set(sys.terms.map((q) => q.id))]; if (!pushers.length) TR.fail('There is no load to optimize for.', 'Add a force, pressure or other load.');
    const F = set.cases === 'separate' && pushers.length > 1 ? pushers.map((id) => sys.load(t, { only: id })) : [sys.load(t)]; if (!F.some((f) => f.some((v) => v))) TR.fail('The loads add up to nothing on the parts that can move.', 'Check the load sizes and where they are applied.');
    if (live.some((l) => ['gravity', 'accel', 'rotvel'].includes(l.kind))) sys.warn('Weight and other inertia loads are taken from the full part: they don’t shrink as material is removed.');
    ctx.progress({ phase: 'Setting up', pct: 0.05, text: 'Filter' }); await ctx.tick();
    const H = neighbours(C, vol.map((v, e) => (design[e] ? v : 0)), rmin, mirror), HT = new Float64Array(ne);
    const filter = (x) => { const o = new Float64Array(ne); for (const e of list) { let s = 0; for (let k = H.ptr[e]; k < H.ptr[e + 1]; k++) s += H.w[k] * x[H.idx[k]]; o[e] = s; } return o; }, back = (g) => { HT.fill(0); for (const e of list) for (let k = H.ptr[e]; k < H.ptr[e + 1]; k++) HT[H.idx[k]] += H.w[k] * g[e]; return HT.slice(); };
    /* smoothed step: pushes filtered densities towards 0 or 1, sharper as beta grows */
    const step = (v, b) => (Math.tanh(b / 2) + Math.tanh(b * (v - 0.5))) / (2 * Math.tanh(b / 2)), slope = (v, b) => (b * (1 - Math.tanh(b * (v - 0.5)) ** 2)) / (2 * Math.tanh(b / 2)), shape = (xf, b) => { const o = new Float64Array(ne).fill(1); for (const e of list) o[e] = solid[e] ? 1 : b ? step(xf[e], b) : xf[e]; return o; };
    /* element stiffness kept in memory when it fits, for the strain energy of each element */
    const bytes = blocks.reduce((s, b) => s + b.ne * b.m * b.m * 8, 0), store = bytes < 4e8 ? new Map() : null;
    const eachK = (cb) => { for (const b of blocks) { let S = store && store.get(b); const xe = new Float64Array(3 * b.npe), m2 = b.m * b.m; if (store && !S) { store.set(b, (S = new Float64Array(b.ne * m2))); for (let e = 0; e < b.ne; e++) TR.el.K(b.type, TR.fe.gather(sys.X, b, e, xe), b.mat, sys.elemO(b, e, null), S.subarray(e * m2, (e + 1) * m2)); } const T = S ? null : new Float64Array(m2); for (let e = 0; e < b.ne; e++) cb(b, e, S ? S.subarray(e * m2, (e + 1) * m2) : TR.el.K(b.type, TR.fe.gather(sys.X, b, e, xe), b.mat, sys.elemO(b, e, null), T) || T); } };
    const energies = (us) => { const w = new Float64Array(ne); eachK((b, e, K) => { const m = b.m; let s = 0; for (const u of us) for (let i = 0; i < m; i++) { const a = u[b.dofs[e * m + i]]; if (!a) continue; let r = 0; const q = i * m; for (let j = 0; j < m; j++) r += K[q + j] * u[b.dofs[e * m + j]]; s += a * r; } w[b.e0 + e] = s; }); return w; };
    sys.assembler(); const card = TR.gpu ? new TR.gpu.Card(set.solver, (t) => sys.warn(t)) : null; let direct = null; const pick = () => { if (direct === null) direct = set.solver === 'direct' || (sys.n < 60000 && la.fits(sys.P, { bytes: 6e8 })) || la.fits(sys.P, { bytes: 1e9, flops: 6e10 }); }; let Fk = null, x0 = F.map(() => null), cg = 0;
    const at = {}; if (TR.gpu) { const m = TR.gpu.map(sys); at.nodes = m.nodes; at.dirs = m.dirs; at.coords = m.coords; } // node and direction of every equation, which the grouped preconditioners use
    const solve = async (rho) => {
      const sc = new Float64Array(ne).fill(1); for (const e of list) sc[e] = Emin + (1 - Emin) * rho[e] ** pen; const K = sys.Kmat({ scale: sc });
      if (card && (await card.take(K, TR.gpu.map(sys)))) { const n0 = card.iters, us = []; for (let i = 0; i < F.length; i++) { const u = await card.solve(F[i], { tol: 1e-6, x0: x0[i] || undefined, tick: ctx.tick }); if (!u) break; us.push((x0[i] = u)); } cg += card.iters - n0; if (us.length === F.length) return us; } pick();
      if (direct) { if (Fk) Fk.refactor(K); else Fk = la.factor(K); return F.map((f) => Float64Array.from(Fk.solve(f))); }
      return F.map((f, i) => { const r = TR.pace.pcg(K, f, { tol: 1e-6, maxIter: 3000, x0: x0[i], precond: 'ic', ...at }); cg += r.iters; if (!r.ok && r.res > 1e-3) TR.fail('The equation solver did not settle on the thinned-out part.', 'Keep more material or use a coarser mesh.'); x0[i] = r.x; return r.x; });
    };

    let x = new Float64Array(ne); { const free = V0 - Vs; for (const e of list) x[e] = solid[e] ? 1 : Math.max(0.01, (keep * V0 - Vs) / free); }
    const curve = [], volC = [], sets = [], stages = [0, 2, 4, 8, 16]; let stage = 0, beta = stages[0], since = 0, move = 0.2, c0 = 0, last = null, it = 0, still = 0, cFull = 0, q = null;
    { const u = await solve(new Float64Array(ne).fill(1)); cFull = u.reduce((s, v, i) => s + la.dot(v, F[i]), 0); await ctx.tick(); }
    const perStage = Math.max(5, Math.floor((iters * 0.6) / (stages.length - 1)));
    for (it = 1; it <= iters; it++) {
      const xf = filter(x), rho = shape(xf, beta), us = await solve(rho); await ctx.tick(); const c = us.reduce((s, v, i) => s + la.dot(v, F[i]), 0), w = energies(us.map((v) => sys.expand(v))); if (it === 1) c0 = c; if (!isFinite(c)) TR.fail('The optimization broke down: the part came apart.', 'Keep more material or use a finer mesh.');
      let vol1 = 0; for (const e of list) vol1 += rho[e] * vol[e]; curve.push([it, c / cFull]); volC.push([it, vol1 / V0]); q = { rho, us, c, v: vol1 / V0 };
      ctx.progress({ phase: 'Optimizing', pct: 0.05 + (0.95 * it) / iters, text: 'Round ' + it + ', ' + ((100 * vol1) / V0).toFixed(1) + '% of the material, ' + (c / cFull).toFixed(3) + ' times the compliance of the full part', series: { 'Compliance against full part': curve, 'Material kept': volC } });
      if (it === 1 || it % Math.max(1, Math.round(iters / 8)) === 0) { const s = sys.split(sys.expand(us[0])); sets.push({ label: 'Round ' + it, t: it, factor: it, u: s.u, rot: s.rot, dens: Float64Array.from(rho), sig: null }); }
      /* sensitivities through the projection and the filter */
      const dc = new Float64Array(ne), dv = new Float64Array(ne); for (const e of list) { const s = solid[e] ? 0 : beta ? slope(xf[e], beta) : 1; dc[e] = -pen * (1 - Emin) * rho[e] ** (pen - 1) * w[e] * s; dv[e] = vol[e] * s; } const gc = back(dc), gv = back(dv);
      /* optimality update: bisection on the multiplier until the projected volume is right */
      let lo = 0, hi = 1e9 * Math.max(1e-30, c / V0), nx = x; for (let k = 0; k < 90 && hi - lo > 1e-9 * (hi + lo); k++) { const m = lo > 0 ? Math.sqrt(lo * hi) : hi * 1e-6 > 1e-300 && k < 60 ? hi / 8 : (lo + hi) / 2; nx = x.slice(); for (const e of list) { if (solid[e]) continue; const b = gv[e] > 0 ? Math.sqrt(Math.max(0, -gc[e] / (gv[e] * m))) : 1; nx[e] = Math.max(0.001, Math.max(x[e] - move, Math.min(1, Math.min(x[e] + move, x[e] * b)))); } const r2 = shape(filter(nx), beta); let v = 0; for (const e of list) v += r2[e] * vol[e]; if (v > keep * V0) lo = m; else hi = m; }
      let ch = 0; for (const e of list) ch = Math.max(ch, Math.abs(nx[e] - x[e])); x = nx; since++; const rel = last ? Math.abs(c - last) / last : 1; last = c;
      if (stage < stages.length - 1 ? since >= perStage || (since > 6 && (ch < 0.02 || rel < 1e-3)) : (since > 8 && ch < 0.01) || (rel < 3e-4 && ++still > 4)) { if (stage === stages.length - 1) break; stage++; beta = stages[stage]; since = 0; still = 0; last = null; move = Math.max(0.1, move * 0.85); }
    }
    if (it > iters) it = iters; if (Fk) Fk.free(); if (card) card.free();
    const s = sys.split(sys.expand(q.us[0])), grey = list.reduce((a, e) => a + 4 * q.rho[e] * (1 - q.rho[e]) * vol[e], 0) / V0; if (!sets.length || sets[sets.length - 1].t !== it) sets.push({ label: 'Round ' + it, t: it, factor: it, u: s.u, rot: s.rot, dens: Float64Array.from(q.rho), sig: null });
    if (grey > 0.15) sys.warn('Many elements ended half full (' + (100 * grey).toFixed(0) + ' percent grey). More rounds or a finer mesh give a clearer layout.');
    log.push(sys.n + ' unknowns, ' + nd + ' elements in the design', it + ' rounds, ' + (100 * q.v).toFixed(1) + ' percent of the material kept', 'Compliance is ' + (q.c / cFull).toFixed(3) + ' times that of the full part'); if (F.length > 1) log.push(F.length + ' load cases added together');
    ctx.progress({ phase: 'Done', pct: 1, text: log[1] });
    return { analysis: an.id, type: 'topo', ok: true, sets, dens: Float64Array.from(q.rho), warnings: sys.warnings, log, curve: { compliance: curve, volume: volC }, conv: {}, stats: { ...TR.pace.told(set.solver, card, direct), eqs: sys.n, nnz: sys.P.nnz, method: card && card.used ? 'graphics card' : direct ? 'direct' : 'iterative', iters: it, cg, compliance: q.c, full: cFull, volume: q.v, grey, rmin, time: (globalThis.performance ? performance.now() : Date.now()) / 1000 - t0 } };
  };
})();
