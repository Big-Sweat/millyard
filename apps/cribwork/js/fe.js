/* Cribwork fe: turns a document, a mesh and one analysis into a system of equations.

   What other solvers use (all vectors are Float64Array):
     sys = TR.fe.build(doc, geom, mesh, analysis, ctx)
     sys.n        free equations            sys.nf   all degrees of freedom ("full" vectors)
     sys.nn       mesh nodes                sys.off  first full dof of node i; nodes past nn are helper nodes (cut bolts, remote points)
     sys.nd[i]    dofs of node i: 3 solid, 2 flat, 6 shell/beam/remote point (ux uy uz rx ry rz)
     sys.blocks   [{type, part, mat, nd, m, ne, conn, e0, o, rigid, dofs}]  dofs = full dof numbers, m per element
     sys.Kmat({scale, t}) sys.Mmat({lumped}) sys.Cmat({omega}) sys.Gmat(uFull)   reduced matrices, one shared pattern (sys.P)
                  scale: Float64Array per global element (topology optimization)
     sys.Kmul(u) sys.Mmul(u) sys.Cmul(v)    full vector in, full force out (needed when supports move, and for reactions)
     sys.loadFull(t, {freq, only, ramp, u})  applied forces on all dofs;  ramp multiplies values that don't vary in time (default 1)
     sys.load(t, o)   reduced load, including the pull of prescribed displacements  -T'K g
     sys.loadC(freq)  [re, im] reduced, with phase angles, without the prescribed-displacement part (add it with Kmul/Mmul on sys.g)
     sys.g(t, o)      full vector of prescribed motion;  sys.expand(q, t, o) = T q + g ;  sys.reduce(f) = T' f
     sys.reaction(loadId, resid, u) -> {F, M, c}   resid = internal - applied, on all dofs
     sys.influence(dir), sys.split(u) -> {u, rot}, sys.eq(node, dof), sys.free (list of rigid motions nothing resists), sys.warnings

   Supports, ties, remote points, joints and rigid parts are equations  sum(c_i u_i) = b(t).
   They are removed by elimination, so u = T q + g holds exactly and nothing depends on a penalty number. */
(function () {
  'use strict';
  const TR = globalThis.TR, FE = (TR.fe = TR.fe || {}), V = TR.v3;
  TR.solvers = TR.solvers || {};
  if (!TR.Cancelled) { TR.Cancelled = class Cancelled extends Error { constructor() { super('Stopped.'); this.cancelled = true; this.plain = true; } }; }

  /* ---------- facet shape functions and Gauss rules ---------- */
  const g2 = 1 / Math.sqrt(3), g3 = Math.sqrt(0.6);
  const RULE = {
    line2: [[-g2, 0, 1], [g2, 0, 1]], line3: [[-g3, 0, 5 / 9], [0, 0, 8 / 9], [g3, 0, 5 / 9]],
    tri3: [[1 / 6, 1 / 6, 1 / 6], [2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6]],
    tri6: (() => { const a = 0.445948490915965, b = 0.091576213509771, wa = 0.111690794839005, wb = 0.054975871827661; return [[a, a, wa], [1 - 2 * a, a, wa], [a, 1 - 2 * a, wa], [b, b, wb], [1 - 2 * b, b, wb], [b, 1 - 2 * b, wb]]; })(),
    quad4: [[-g2, -g2, 1], [g2, -g2, 1], [g2, g2, 1], [-g2, g2, 1]], quad8: []
  };
  for (const [a, wa] of [[-g3, 5 / 9], [0, 8 / 9], [g3, 5 / 9]]) for (const [b, wb] of [[-g3, 5 / 9], [0, 8 / 9], [g3, 5 / 9]]) RULE.quad8.push([a, b, wa * wb]);
  const NF = { line2: 2, line3: 3, tri3: 3, tri6: 6, quad4: 4, quad8: 8, point: 1 };
  /* N[n], D[2n] = dN/dr then dN/ds interleaved */
  function fshape(type, r, s, N, D) {
    switch (type) {
      case 'point': N[0] = 1; D[0] = D[1] = 0; return;
      case 'line2': N[0] = (1 - r) / 2; N[1] = (1 + r) / 2; D[0] = -0.5; D[2] = 0.5; D[1] = D[3] = 0; return;
      case 'line3': N[0] = (r * (r - 1)) / 2; N[1] = (r * (r + 1)) / 2; N[2] = 1 - r * r; D[0] = r - 0.5; D[2] = r + 0.5; D[4] = -2 * r; D[1] = D[3] = D[5] = 0; return;
      case 'tri3': N[0] = 1 - r - s; N[1] = r; N[2] = s; D[0] = D[1] = -1; D[2] = 1; D[3] = 0; D[4] = 0; D[5] = 1; return;
      case 'tri6': { const t = 1 - r - s; N[0] = t * (2 * t - 1); N[1] = r * (2 * r - 1); N[2] = s * (2 * s - 1); N[3] = 4 * t * r; N[4] = 4 * r * s; N[5] = 4 * s * t;
        D[0] = D[1] = 1 - 4 * t; D[2] = 4 * r - 1; D[3] = 0; D[4] = 0; D[5] = 4 * s - 1; D[6] = 4 * (t - r); D[7] = -4 * r; D[8] = 4 * s; D[9] = 4 * r; D[10] = -4 * s; D[11] = 4 * (t - s); return; }
      case 'quad4': { const a = 1 - r, b = 1 + r, c = 1 - s, d = 1 + s; N[0] = (a * c) / 4; N[1] = (b * c) / 4; N[2] = (b * d) / 4; N[3] = (a * d) / 4;
        D[0] = -c / 4; D[1] = -a / 4; D[2] = c / 4; D[3] = -b / 4; D[4] = d / 4; D[5] = b / 4; D[6] = -d / 4; D[7] = a / 4; return; }
      case 'quad8': { const X = [-1, 1, 1, -1], Y = [-1, -1, 1, 1];
        for (let i = 0; i < 4; i++) { const x = X[i], y = Y[i], a = 1 + r * x, b = 1 + s * y; N[i] = (a * b * (r * x + s * y - 1)) / 4; D[2 * i] = (x * b * (2 * r * x + s * y)) / 4; D[2 * i + 1] = (y * a * (r * x + 2 * s * y)) / 4; }
        N[4] = ((1 - r * r) * (1 - s)) / 2; D[8] = -r * (1 - s); D[9] = -(1 - r * r) / 2;
        N[5] = ((1 + r) * (1 - s * s)) / 2; D[10] = (1 - s * s) / 2; D[11] = -s * (1 + r);
        N[6] = ((1 - r * r) * (1 + s)) / 2; D[12] = -r * (1 + s); D[13] = (1 - r * r) / 2;
        N[7] = ((1 - r) * (1 - s * s)) / 2; D[14] = -(1 - s * s) / 2; D[15] = -s * (1 - r); }
    }
  }
  const TABLE = {};
  for (const k in RULE) { const n = NF[k], ng = RULE[k].length, N = new Float64Array(ng * n), D = new Float64Array(ng * 2 * n), w = new Float64Array(ng); RULE[k].forEach((p, g) => { fshape(k, p[0], p[1], N.subarray(g * n), D.subarray(g * 2 * n)); w[g] = p[2]; }); TABLE[k] = { n, ng, N, D, w }; }
  FE.fshape = fshape; FE.ftable = TABLE; FE.fn = NF;

  /* ---------- small linear algebra ---------- */
  /* eigen of a small symmetric matrix by Jacobi; returns {w, v} with eigenvector j in v[i*n+j] */
  FE.eigSym = function (A, n) {
    const a = Float64Array.from(A), v = new Float64Array(n * n);
    for (let i = 0; i < n; i++) v[i * n + i] = 1;
    for (let sweep = 0; sweep < 40; sweep++) {
      let off = 0, dg = 0;
      for (let i = 0; i < n; i++) { dg += a[i * n + i] ** 2; for (let j = 0; j < i; j++) off += a[i * n + j] ** 2; }
      if (off <= 1e-28 * (dg + off) || off === 0) break;
      for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]; if (Math.abs(apq) < 1e-300) continue;
        const th = (a[q * n + q] - a[p * n + p]) / (2 * apq), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const x = a[k * n + p], y = a[k * n + q]; a[k * n + p] = c * x - s * y; a[k * n + q] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = a[p * n + k], y = a[q * n + k]; a[p * n + k] = c * x - s * y; a[q * n + k] = s * x + c * y; }
        for (let k = 0; k < n; k++) { const x = v[k * n + p], y = v[k * n + q]; v[k * n + p] = c * x - s * y; v[k * n + q] = s * x + c * y; }
      }
    }
    const w = new Float64Array(n); for (let i = 0; i < n; i++) w[i] = a[i * n + i];
    return { w, v };
  };
  /* inverse of a 3x3 symmetric tensor with the directions it can't resolve left out */
  function pinv3(I) {
    const { w, v } = FE.eigSym(I, 3), top = Math.max(Math.abs(w[0]), Math.abs(w[1]), Math.abs(w[2])), out = new Float64Array(9), lost = [];
    for (let k = 0; k < 3; k++) {
      const a = [v[k], v[3 + k], v[6 + k]];
      if (Math.abs(w[k]) <= 1e-9 * top || top === 0) { lost.push(a); continue; }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[3 * i + j] += (a[i] * a[j]) / w[k];
    }
    return { inv: out, lost };
  }
  /* rotation vector helpers: R = exp(skew(a)); H maps d(a) to the spin it causes */
  FE.expRot = function (a) {
    const t2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2], t = Math.sqrt(t2), A = t < 1e-5 ? 1 - t2 / 6 : Math.sin(t) / t, B = t < 1e-5 ? 0.5 - t2 / 24 : (1 - Math.cos(t)) / t2, [x, y, z] = a;
    return [1 - B * (y * y + z * z), B * x * y - A * z, B * x * z + A * y, B * x * y + A * z, 1 - B * (x * x + z * z), B * y * z - A * x, B * x * z - A * y, B * y * z + A * x, 1 - B * (x * x + y * y)];
  };
  FE.spinMap = function (a) {
    const t2 = a[0] * a[0] + a[1] * a[1] + a[2] * a[2], t = Math.sqrt(t2), B = t < 1e-4 ? 0.5 - t2 / 24 : (1 - Math.cos(t)) / t2, C = t < 1e-4 ? 1 / 6 - t2 / 120 : (t - Math.sin(t)) / (t2 * t), [x, y, z] = a;
    return [1 - C * (y * y + z * z), C * x * y - B * z, C * x * z + B * y, C * x * y + B * z, 1 - C * (x * x + z * z), C * y * z - B * x, C * x * z - B * y, C * y * z + B * x, 1 - C * (x * x + y * y)];
  };
  FE.logRot = function (R) {
    const c = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2)), t = Math.acos(c), v = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
    if (t < 1e-7) return [v[0] / 2, v[1] / 2, v[2] / 2];
    if (Math.PI - t < 1e-5) { const d = [R[0], R[4], R[8]], i = d.indexOf(Math.max(...d)), a = [R[i] , R[3 + i], R[6 + i]]; a[i] += 1; return V.mul(V.unit(a), t); }
    const f = t / (2 * Math.sin(t)); return [v[0] * f, v[1] * f, v[2] * f];
  };
  const mm3 = (A, B) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; return o; };
  const tr3 = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
  FE.mm3 = mm3; FE.tr3 = tr3; FE.pinv3 = pinv3;

  /* ---------- scopes ---------- */
  FE.plain = function (doc, scope) {
    let s = scope, k = 0;
    while (s && s.kind === 'named' && k++ < 20) { const id = s.id, hit = (doc.named || []).find((q) => q.id === id); s = hit ? hit.scope : null; }
    return s || null;
  };
  const live = (list) => (list || []).filter((q) => q && !q.off);
  FE.live = live;
  const partOf = (doc, id) => doc.parts.find((p) => p.id === id);
  FE.empty = function (doc, scope) { const s = FE.plain(doc, scope); return !s || (s.kind !== 'all' && !(s.items && s.items.some(([p]) => { const q = partOf(doc, p); return q && !q.suppressed; }))); };
  const timed = (v) => !!(v && (v.tab || (v.fn != null && /\b(t|time|freq)\b/.test(v.fn))));
  FE.timed = timed;
  /* a load value; numbers and formulas without time follow the ramp */
  const rval = (v, t, x, f, ramp) => (timed(v) ? 1 : ramp) * TR.val(v, t, x[0], x[1], x[2], f);
  function rvec(o, t, x, f, R, ramp) {
    let v;
    if (o.by === 'comp') v = [rval(o.x, t, x, f, ramp), rval(o.y, t, x, f, ramp), rval(o.z, t, x, f, ramp)];
    else { const m = rval(o.mag, t, x, f, ramp), d = V.unit(o.dir || [0, 0, -1]); v = [d[0] * m, d[1] * m, d[2] * m]; }
    return R ? TR.mv(R, v) : v;
  }
  const spatialVec = (o) => (o.by === 'comp' ? TR.isSpatial(o.x) || TR.isSpatial(o.y) || TR.isSpatial(o.z) : TR.isSpatial(o.mag));
  /* axes at a point: columns are the local directions, in global */
  FE.axesAt = function (cs, x) {
    if (cs.type !== 'cyl') return cs.R;
    const R = cs.R, d = V.sub(x, cs.o), ez = [R[2], R[5], R[8]], a = V.dot(d, ez), p = [d[0] - a * ez[0], d[1] - a * ez[1], d[2] - a * ez[2]], l = V.len(p), er = l > 1e-12 ? V.mul(p, 1 / l) : [R[0], R[3], R[6]], et = V.cross(ez, er);
    return [er[0], et[0], ez[0], er[1], et[1], ez[1], er[2], et[2], ez[2]];
  };

  /* a cylinder through a set of facets: axis from the normals, centre by least squares */
  FE.fitCylinder = function (X, facets) {
    const S = new Float64Array(9), pts = [], nrm = []; let area = 0;
    eachFacetGP(X, facets, (x, n, w) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[3 * i + j] += w * n[i] * n[j]; pts.push([...x]); nrm.push([...n]); area += w; });
    if (!area) return null;
    const { w, v } = FE.eigSym(S, 3); let k = 0; if (w[1] < w[k]) k = 1; if (w[2] < w[k]) k = 2;
    if (w[k] > 0.02 * area) return null;
    const d = V.unit([v[k], v[3 + k], v[6 + k]]), e1 = V.perp(d), e2 = V.cross(d, e1);
    // |p - c|^2 = r^2 -> 2 c.p + (r^2 - c^2) = p^2
    const M = new Float64Array(9), b = [0, 0, 0];
    for (const p of pts) { const a = [2 * V.dot(p, e1), 2 * V.dot(p, e2), 1], q = (a[0] * a[0] + a[1] * a[1]) / 4; for (let i = 0; i < 3; i++) { b[i] += a[i] * q; for (let j = 0; j < 3; j++) M[3 * i + j] += a[i] * a[j]; } }
    const s = solveDense(M, b, 3); if (!s) return null;
    const o = V.add(V.mul(e1, s[0]), V.mul(e2, s[1])), r = Math.sqrt(Math.max(0, s[2] + s[0] * s[0] + s[1] * s[1]));
    return { o, d, r };
  };
  function solveDense(M, b, n) {
    const a = Float64Array.from(M), x = Float64Array.from(b);
    for (let i = 0; i < n; i++) {
      let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(a[k * n + i]) > Math.abs(a[p * n + i])) p = k;
      if (Math.abs(a[p * n + i]) < 1e-300) return null;
      if (p !== i) { for (let j = 0; j < n; j++) { const t = a[i * n + j]; a[i * n + j] = a[p * n + j]; a[p * n + j] = t; } const t = x[i]; x[i] = x[p]; x[p] = t; }
      for (let k = i + 1; k < n; k++) { const f = a[k * n + i] / a[i * n + i]; if (!f) continue; for (let j = i; j < n; j++) a[k * n + j] -= f * a[i * n + j]; x[k] -= f * x[i]; }
    }
    for (let i = n - 1; i >= 0; i--) { for (let j = i + 1; j < n; j++) x[i] -= a[i * n + j] * x[j]; x[i] /= a[i * n + i]; }
    return x;
  }
  FE.solveDense = solveDense;

  /* loop over Gauss points of boundary facets: cb(x, unit normal, weight = dA, N (row view), conn offset, facet group, facet index) */
  function eachFacetGP(X, facets, cb) {
    const x = [0, 0, 0], n = [0, 0, 0];
    for (const g of facets) {
      const T = TABLE[g.type], k = T.n;
      for (let e = 0; e < g.n; e++) for (let q = 0; q < T.ng; q++) {
        let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0; x[0] = x[1] = x[2] = 0;
        for (let i = 0; i < k; i++) {
          const p = 3 * g.conn[e * k + i], N = T.N[q * k + i], dr = T.D[q * 2 * k + 2 * i], ds = T.D[q * 2 * k + 2 * i + 1], px = X[p], py = X[p + 1], pz = X[p + 2];
          x[0] += N * px; x[1] += N * py; x[2] += N * pz; ax += dr * px; ay += dr * py; az += dr * pz; bx += ds * px; by += ds * py; bz += ds * pz;
        }
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, J = Math.hypot(nx, ny, nz) || 1e-300;
        n[0] = nx / J; n[1] = ny / J; n[2] = nz / J;
        cb(x, n, J * T.w[q], T.N, q * k, g, e, k);
      }
    }
  }
  function eachLineGP(X, lines, cb) {
    const x = [0, 0, 0], a = [0, 0, 0];
    for (const l of lines) {
      const k = l.npl, T = TABLE[k === 3 ? 'line3' : 'line2'];
      for (let e = 0; e < l.n; e++) for (let q = 0; q < T.ng; q++) {
        x[0] = x[1] = x[2] = a[0] = a[1] = a[2] = 0;
        for (let i = 0; i < k; i++) { const p = 3 * l.conn[e * k + i], N = T.N[q * k + i], dr = T.D[q * 2 * k + 2 * i]; for (let c = 0; c < 3; c++) { x[c] += N * X[p + c]; a[c] += dr * X[p + c]; } }
        const J = Math.hypot(a[0], a[1], a[2]) || 1e-300; a[0] /= J; a[1] /= J; a[2] /= J;
        cb(x, a, J * T.w[q], T.N, q * k, l, e, k);
      }
    }
  }
  FE.eachFacetGP = eachFacetGP; FE.eachLineGP = eachLineGP;

  /* ==================================================================== build */
  FE.build = function (doc, geom, mesh, analysis, ctx) {
    const sys = Object.create(proto);
    const nn = mesh.nn, set = analysis.set || {}, warnings = [];
    const warn = (t) => { if (!warnings.includes(t)) warnings.push(t); };
    Object.assign(sys, { doc, geom, mesh, analysis, ctx: ctx || {}, nn, warnings, warn, log: [], large: !!set.large, eqs: [], pilots: [], extras: [], terms: [], ground: [], contacts: [], springs: [], bolts: [], links: [], free: [], owners: {} });
    const matOf = (id) => doc.materials.find((m) => m.id === id);

    /* ---- blocks ---- */
    sys.blocks = [];
    const ndMesh = new Uint8Array(nn), partIdx = new Int32Array(nn).fill(-1), partList = [];
    for (const b of mesh.blocks) {
      const part = partOf(doc, b.part); if (!part || part.suppressed) continue;
      let mat = matOf(part.mat);
      if (!mat) TR.fail(`“${part.name}” has no material.`, 'Pick a material in the part’s settings.');
      if (TR.mat && TR.mat.forPart) mat = TR.mat.forPart(mat, part);
      const E = TR.ET[b.type], flat = b.flat || (E.dim === 2 && !E.shell ? (part.flat && part.flat !== 'shell' ? part.flat : 'pstress') : undefined), nd = flat ? 2 : E.rot ? 6 : 3;
      const o = { flat, th: E.dim === 2 ? part.thick || 1 : undefined };
      if (flat === 'pstrain' || flat === 'axi') o.th = 1;
      if (E.shell) o.off = part.shellOff || 'mid';
      if (E.beam) { o.sec = TR.mat && TR.mat.section ? TR.mat.section(part) : null; o.up = part.up || [0, 0, 1]; }
      let pi = partList.indexOf(b.part); if (pi < 0) { pi = partList.length; partList.push(b.part); }
      for (let i = 0; i < b.conn.length; i++) { const q = b.conn[i]; if (nd > ndMesh[q]) ndMesh[q] = nd; partIdx[q] = pi; }
      sys.blocks.push({ type: b.type, E, part, mat, nd, m: nd * E.npe, npe: E.npe, ne: b.ne, conn: b.conn, e0: b.e0, o, rigid: part.stiffness === 'rigid', Tref: part.Tref != null && part.Tref !== '' ? part.Tref : mat.Tref != null ? mat.Tref : 295.15, dofs: null, pi });
    }
    if (!sys.blocks.length) TR.fail('There is nothing to solve: no part has a mesh.', 'Make the mesh first, and check that parts aren’t left out.');
    sys.partList = partList; sys.partIdx = partIdx;
    sys.is2D = sys.blocks.every((b) => b.nd === 2);

    /* ---- helper nodes: cut bolts first, then remote points ---- */
    const Xx = [], extraNd = [], extraPart = [];
    sys.addNode = (p, nd, pi) => { Xx.push(p[0], p[1], p[2]); extraNd.push(nd); extraPart.push(pi == null ? -1 : pi); return nn + extraNd.length - 1; };
    sys.xOf = (i) => (i < nn ? [mesh.X[3 * i], mesh.X[3 * i + 1], mesh.X[3 * i + 2]] : [Xx[3 * (i - nn)], Xx[3 * (i - nn) + 1], Xx[3 * (i - nn) + 2]]);
    sys.ndOf = (i) => (i < nn ? ndMesh[i] : extraNd[i - nn]);
    const loads = live(analysis.loads), conns = live(doc.connections);
    /* equations are written against (node, component) and turned into dof numbers once all helper nodes exist */
    const raw = [];
    const eqn = (terms, val, owner, pref, nlf) => { const T = terms.filter((a) => a[1] < sys.ndOf(a[0])); if (T.length || (val && nlf)) raw.push({ T, val: val || null, owner: owner || null, pref: pref || null, nlf: nlf || null }); };
    sys._eqn = eqn;

    for (const l of loads) if (l.kind === 'bolt' && analysis.type === 'static') cutBolt(sys, l, eqn);

    /* ---- rigid parts ---- */
    for (const b of sys.blocks) if (b.rigid && !sys.links.some((k) => k.part === b.part.id)) {
      const nodes = mesh.partNodes[b.part.id], c = [0, 0, 0]; for (const i of nodes) { c[0] += mesh.X[3 * i]; c[1] += mesh.X[3 * i + 1]; c[2] += mesh.X[3 * i + 2]; }
      const p = V.mul(c, 1 / nodes.length), node = sys.addNode(p, 6, -1);
      sys.links.push({ part: b.part.id, node, p, nodes, rigid: true }); rigidLink(sys, node, p, nodes, eqn);
    }

    /* ---- supports and loads ---- */
    for (const l of loads) { const f = SUPPORT[l.kind]; if (f) { if (needsScope(l) && FE.empty(doc, l.scope)) { warn(`“${l.name}” isn’t applied to anything, so it was skipped.`); continue; } sys.owners[l.id] = { l }; f(sys, l, eqn); } }
    for (const l of loads) { const f = LOAD[l.kind]; if (f) { if (needsScope(l) && FE.empty(doc, l.scope)) { warn(`“${l.name}” isn’t applied to anything, so it was skipped.`); continue; } f(sys, l, eqn); } }
    setupTemperature(sys, loads);

    /* ---- connections ---- */
    for (const c of conns) {
      const bad = ['a', 'b'].filter((k) => c.kind !== 'pointMass' && !(k === 'a' && c.ground) && FE.empty(doc, c[k]));
      if (c.kind === 'pointMass' && FE.empty(doc, c.a)) bad.push('a');
      if (bad.length) { warn(`“${c.name}” has an empty side, so it was skipped.`); continue; }
      const f = CONN[c.kind]; if (f) f(sys, c, eqn);
    }
    pinLoosePilots(sys, eqn);

    /* ---- number the dofs ---- */
    const nx = nn + extraNd.length; sys.nx = nx;
    sys.X = new Float64Array(3 * nx); sys.X.set(mesh.X); sys.X.set(Xx, 3 * nn);
    sys.nd = new Uint8Array(nx); sys.nd.set(ndMesh); sys.nd.set(extraNd, nn);
    sys.partIdxX = new Int32Array(nx).fill(-1); sys.partIdxX.set(partIdx); sys.partIdxX.set(extraPart, nn);
    sys.off = new Int32Array(nx + 1); for (let i = 0; i < nx; i++) sys.off[i + 1] = sys.off[i] + sys.nd[i];
    sys.nf = sys.off[nx];
    sys.dofNode = new Int32Array(sys.nf); for (let i = 0; i < nx; i++) sys.dofNode.fill(i, sys.off[i], sys.off[i + 1]);
    for (const b of sys.blocks) {
      b.dofs = new Int32Array(b.ne * b.m); let k = 0;
      for (let i = 0; i < b.conn.length; i++) { const d = sys.off[b.conn[i]]; for (let c = 0; c < b.nd; c++) b.dofs[k++] = d + c; }
    }
    sys.eqs = raw.map((r) => ({ d: Int32Array.from(r.T, (a) => sys.off[a[0]] + a[1]), c: Float64Array.from(r.T, (a) => a[2]), val: r.val, owner: r.owner, pref: r.pref ? sys.off[r.pref[0]] + r.pref[1] : -1, nlf: r.nlf, T: r.nlf ? r.T : null }));
    for (const x of sys.extras) x.dofs = Int32Array.from(x.at, (a) => (a[1] < sys.nd[a[0]] ? sys.off[a[0]] + a[1] : -1));

    /* ---- contact that stays linear: bonded and no-separation, or closed contact in a linear analysis ---- */
    sys.linContacts = [];
    if (TR.contact && TR.contact.attach) TR.contact.attach(sys, conns.filter((c) => c.kind === 'contact' && !FE.empty(doc, c.a) && !FE.empty(doc, c.b)));
    else if (conns.some((c) => c.kind === 'contact')) warn('Contacts were ignored because the contact module isn’t loaded.');

    eliminate(sys);
    findFree(sys);
    if (sys.free.length && set.inertiaRelief && analysis.type === 'static') relieve(sys);
    numberFree(sys);
    sys.weakK = 0;
    if (analysis.type === 'static' && !set.inertiaRelief && (set.weak === 'on' || (set.weak === 'auto' && sys.free.length))) sys.weakK = 1e-7;
    return sys;
  };
  const needsScope = (l) => { const d = TR.schema.load[l.kind]; return d.fields.some((f) => f.k === 'scope'); };

  /* ==================================================================== supports */
  const items = (doc, scope) => { const s = FE.plain(doc, scope); const once = new Set(); return s && s.items ? s.items.filter(([p, i]) => { const k = p + ':' + i; if (once.has(k)) return false; once.add(k); const q = partOf(doc, p); return q && !q.suppressed; }).map((it) => ({ kind: s.kind, items: [it] })) : [s]; };
  function pick(sys, scope) {
    const p = TR.mesh.pick(sys.doc, sys.geom, sys.mesh, scope);
    if (p.nodes.some((i) => sys.partIdx[i] < 0)) p.nodes = p.nodes.filter((i) => sys.partIdx[i] >= 0);
    return p;
  }
  FE.pick = pick;
  const gface = (sys, scope) => { const it = scope.items && scope.items[0]; if (!sys.geom || !it) return null; const gp = (sys.geom.parts || []).find((q) => q.id === it[0]); return gp && scope.kind === 'face' ? (gp.faces || []).find((f) => f.id === it[1]) || null : null; };
  FE.gface = gface;
  /* one constraint direction at a node */
  function dirEq(eqn, i, a, val, owner) {
    let k = 0; for (let c = 1; c < 3; c++) if (Math.abs(a[c]) > Math.abs(a[k])) k = c;
    const T = []; for (let c = 0; c < 3; c++) if (Math.abs(a[c]) > 1e-12) T.push([i, c, a[c]]);
    eqn(T, val, owner, [i, k]);
  }
  /* unit outward normal at each node of one face, exact on planes, cylinders and spheres when the geometry is known */
  function nodeNormals(sys, sc, p) {
    const X = sys.mesh.X, out = new Map(), f = gface(sys, sc);
    const acc = (i, n, w) => { let v = out.get(i); if (!v) out.set(i, (v = [0, 0, 0])); v[0] += n[0] * w; v[1] += n[1] * w; v[2] += n[2] * w; };
    if (p.facets.length) for (const g of p.facets) { const n = NF[g.type], N = new Float64Array(n), D = new Float64Array(2 * n), C = { tri3: [[0, 0], [1, 0], [0, 1]], tri6: [[0, 0], [1, 0], [0, 1], [0.5, 0], [0.5, 0.5], [0, 0.5]], quad4: [[-1, -1], [1, -1], [1, 1], [-1, 1]], quad8: [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [1, 0], [0, 1], [-1, 0]] }[g.type];
      for (let e = 0; e < g.n; e++) for (let q = 0; q < n; q++) { fshape(g.type, C[q][0], C[q][1], N, D); const a = [0, 0, 0], b = [0, 0, 0]; for (let i = 0; i < n; i++) { const m = 3 * g.conn[e * n + i]; for (let c = 0; c < 3; c++) { a[c] += D[2 * i] * X[m + c]; b[c] += D[2 * i + 1] * X[m + c]; } } acc(g.conn[e * n + q], V.cross(a, b), 1); } }
    else for (const l of p.lines) { const side = lineSides(sys, l, sc.items[0][0]); eachLineGP(X, [l], (x, a, w, N, s, g, e, k) => { const n = side(e, a); for (let i = 0; i < k; i++) acc(g.conn[e * k + i], n, w); }); }
    for (const [i, v] of out) {
      let n = V.unit(v);
      if (f && f.type === 'plane' && f.n) n = V.dot(f.n, n) < 0 ? V.mul(f.n, -1) : [...f.n];
      else if (f && f.type === 'cylinder' && f.axis) { const d = V.unit(f.axis.d), r = V.sub(sys.xOf(i), f.axis.o), q = V.sub(r, V.mul(d, V.dot(r, d))); if (V.len(q) > 1e-12) { const u = V.unit(q); n = V.dot(u, n) < 0 ? V.mul(u, -1) : u; } }
      else if (f && f.type === 'sphere' && f.c) { const q = V.unit(V.sub(sys.xOf(i), f.axis ? f.axis.o : f.c)); if (Math.abs(V.dot(q, n)) > 0.9) n = V.dot(q, n) < 0 ? V.mul(q, -1) : q; }
      out.set(i, n);
    }
    return out;
  }
  FE.nodeNormals = nodeNormals;
  /* in-plane outward normal of an edge of a flat or shell part: away from the element beside it */
  function lineSides(sys, l, partId) {
    sys._edgeElems = sys._edgeElems || new Map();
    let M = sys._edgeElems.get(partId);
    if (!M) {
      M = new Map(); sys._edgeElems.set(partId, M);
      for (const b of sys.mesh.blocks) if (b.part === partId && TR.ET[b.type].dim === 2) { const E = TR.ET[b.type]; for (let e = 0; e < b.ne; e++) for (const [i, j] of E.edges) { const p = b.conn[e * E.npe + i], q = b.conn[e * E.npe + j]; M.set(Math.min(p, q) * 1e8 + Math.max(p, q), [b, e]); } }
    }
    const X = sys.mesh.X;
    const f = function (e, a) {
      const k = l.npl, p = l.conn[e * k], q = l.conn[e * k + 1], hit = M.get(Math.min(p, q) * 1e8 + Math.max(p, q));
      if (!hit) return V.unit(V.cross(a, [0, 0, 1]));
      const [b, el] = hit, E = TR.ET[b.type], c = [0, 0, 0]; for (let i = 0; i < E.nc; i++) { const m = 3 * b.conn[el * E.npe + i]; for (let d = 0; d < 3; d++) c[d] += X[m + d] / E.nc; }
      const v = [X[3 * p] - c[0], X[3 * p + 1] - c[1], X[3 * p + 2] - c[2]], u = V.sub(v, V.mul(a, V.dot(v, a))); return V.unit(u);
    };
    f.elem = (e) => { const k = l.npl, p = l.conn[e * k], q = l.conn[e * k + 1], hit = M.get(Math.min(p, q) * 1e8 + Math.max(p, q)); return hit ? hit[0].e0 + hit[1] : -1; };
    return f;
  }
  FE.lineSides = lineSides;

  const SUPPORT = {
    fixed(sys, l, eqn) { const p = pick(sys, l.scope); for (const i of p.nodes) for (let c = 0; c < sys.ndOf(i); c++) eqn([[i, c, 1]], null, l.id, [i, c]); },
    simpleSup(sys, l, eqn) { const p = pick(sys, l.scope); for (const i of p.nodes) for (let c = 0; c < Math.min(3, sys.ndOf(i)); c++) eqn([[i, c, 1]], null, l.id, [i, c]); },
    fixedRot(sys, l, eqn) { const p = pick(sys, l.scope); let any = false; for (const i of p.nodes) if (sys.ndOf(i) === 6) { any = true; ['rx', 'ry', 'rz'].forEach((k, c) => { if (l[k]) eqn([[i, 3 + c, 1]], null, l.id, [i, 3 + c]); }); } if (!any) sys.warn(`“${l.name}” has no effect: solid parts have no rotations of their own. Use a remote displacement.`); },
    disp(sys, l, eqn) {
      const p = pick(sys, l.scope), cs = TR.csys(sys.doc, l.cs); let any = false;
      for (const i of p.nodes) { const x = sys.xOf(i), R = FE.axesAt(cs, x); ['ux', 'uy', 'uz'].forEach((k, c) => { const v = l[k]; if (v == null || v === '') return; any = true; dirEq(eqn, i, [R[c], R[3 + c], R[6 + c]], v === 0 ? null : (t, r, f) => rval(v, t, x, f, r), l.id); }); }
      if (!any) sys.warn(`“${l.name}” leaves every direction free, so it holds nothing.`);
    },
    frictionless(sys, l, eqn) { for (const sc of items(sys.doc, l.scope)) { const p = pick(sys, sc); for (const [i, n] of nodeNormals(sys, sc, p)) dirEq(eqn, i, n, null, l.id); } },
    cylSup(sys, l, eqn) {
      const seen = new Set();
      for (const sc of items(sys.doc, l.scope)) {
        const p = pick(sys, sc), f = gface(sys, sc), a = f && f.axis && f.axis.d ? { o: f.axis.o, d: f.axis.d } : FE.fitCylinder(sys.mesh.X, p.facets);
        if (!a) { sys.warn(`“${l.name}” needs a round face. The one picked isn’t a cylinder, so it was skipped.`); continue; }
        const z = V.unit(a.d), cs = { type: 'cyl', o: a.o, R: (() => { const x = V.perp(z), y = V.cross(z, x); return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]; })() };
        for (const i of p.nodes) { if (seen.has(i)) continue; seen.add(i); const R = FE.axesAt(cs, sys.xOf(i)); [l.radial, l.tangential, l.axial].forEach((q, c) => { if (q === 'fixed') dirEq(eqn, i, [R[c], R[3 + c], R[6 + c]], null, l.id); }); }
      }
    },
    remoteDisp(sys, l, eqn) {
      const node = attach(sys, l.scope, l.behave, l.at, eqn, { need: 'motion', name: l.name }), cs = TR.csys(sys.doc, l.cs), R = cs.R, x = sys.xOf(node);
      sys.owners[l.id].c = x;
      ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'].forEach((k, c) => {
        const v = l[k]; if (v == null || v === '') return; const j = c % 3, b = c > 2 ? 3 : 0, a = [R[j], R[3 + j], R[6 + j]], T = [];
        for (let d = 0; d < 3; d++) if (Math.abs(a[d]) > 1e-12) T.push([node, b + d, a[d]]);
        eqn(T, v === 0 ? null : (t, r, f) => rval(v, t, x, f, r), l.id);
      });
    },
    elasticSup(sys, l) {
      let any = false;
      for (const sc of items(sys.doc, l.scope)) {
        const p = pick(sys, sc), k = +l.k || 0;
        if (p.facets.length) foundation(sys, p.facets, k, l.id);
        else for (const ln of p.lines) foundationLine(sys, ln, sc.items[0][0], k, l.id);
        any = true;
      }
      if (any) sys.owners[l.id].elastic = true;
    },
    compOnly(sys, l) { sys.ground.push({ l, facets: items(sys.doc, l.scope).flatMap((sc) => pick(sys, sc).facets) }); sys.owners[l.id].ground = true; }
  };
  function foundation(sys, facets, k, owner) {
    const X = sys.mesh.X;
    for (const g of facets) {
      const n = NF[g.type];
      for (let e = 0; e < g.n; e++) {
        const K = new Float64Array(9 * n * n);
        eachFacetGP(X, [{ type: g.type, n: 1, conn: g.conn.subarray(e * n, e * n + n) }], (x, nv, w, N, s) => { for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const q = k * w * N[s + i] * N[s + j]; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) K[(3 * i + a) * 3 * n + 3 * j + b] += q * nv[a] * nv[b]; } });
        const at = []; for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) at.push([g.conn[e * n + i], a]);
        sys.extras.push({ owner, at, K, tag: 'foundation' });
      }
    }
  }
  function foundationLine(sys, l, partId, k, owner) {
    const side = lineSides(sys, l, partId), n = l.npl, b = sys.blocks.find((q) => q.part.id === partId), axi = b.o.flat === 'axi', th = axi ? 1 : b.o.th || 1;
    for (let e = 0; e < l.n; e++) {
      const K = new Float64Array(9 * n * n);
      eachLineGP(sys.mesh.X, [{ npl: n, n: 1, conn: l.conn.subarray(e * n, e * n + n) }], (x, a, w0, N, s) => { const nv = side(e, a), w = w0 * th * (axi ? 2 * Math.PI * x[0] : 1); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const q = k * w * N[s + i] * N[s + j]; for (let c = 0; c < 3; c++) for (let d = 0; d < 3; d++) K[(3 * i + c) * 3 * n + 3 * j + d] += q * nv[c] * nv[d]; } });
      const at = []; for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) at.push([l.conn[e * n + i], a]);
      sys.extras.push({ owner, at, K, tag: 'foundation' });
    }
  }

  /* ==================================================================== remote points */
  /* weights of a scope's nodes: the integral of each shape function, so averages are averages over the area, edge or volume */
  FE.weights = function (sys, p) {
    const X = sys.mesh.X, w = new Map(), add = (i, v) => w.set(i, (w.get(i) || 0) + v);
    if (p.facets.length) eachFacetGP(X, p.facets, (x, n, dA, N, s, g, e, k) => { for (let i = 0; i < k; i++) add(g.conn[e * k + i], N[s + i] * dA); });
    else if (p.lines.length) eachLineGP(X, p.lines, (x, a, ds, N, s, g, e, k) => { for (let i = 0; i < k; i++) add(g.conn[e * k + i], N[s + i] * ds); });
    else if (p.elems && p.elems.length) { const has = new Set(p.parts); for (const b of sys.blocks) if (has.has(b.part.id)) { const xe = new Float64Array(3 * b.npe); for (let e = 0; e < b.ne; e++) { gather(X, b, e, xe); const v = TR.el.vol(b.type, xe, b.o) / b.npe; for (let i = 0; i < b.npe; i++) add(b.conn[e * b.npe + i], v); } } }
    else for (const i of p.nodes) add(i, 1);
    let top = 0; for (const v of w.values()) top = Math.max(top, Math.abs(v));
    const nodes = [], ww = []; for (const [i, v] of w) if (Math.abs(v) > 1e-9 * top && sys.partIdx[i] >= 0) { nodes.push(i); ww.push(v); }
    return { nodes, w: ww };
  };
  function centre(sys, W) { const c = [0, 0, 0]; let s = 0; W.nodes.forEach((i, k) => { const x = sys.xOf(i), w = W.w[k]; s += w; c[0] += w * x[0]; c[1] += w * x[1]; c[2] += w * x[2]; }); return { c: V.mul(c, 1 / s), W: s }; }
  FE.scopeCentre = function (sys, scope) { return centre(sys, FE.weights(sys, pick(sys, scope))).c; };
  /* average motion of a set of nodes: translation of their centre and least-squares rotation */
  function spread(X, nodes, w) {
    let s = 0; const c = [0, 0, 0]; nodes.forEach((i, k) => { s += w[k]; for (let a = 0; a < 3; a++) c[a] += w[k] * X(i)[a]; });
    for (let a = 0; a < 3; a++) c[a] /= s;
    const I = new Float64Array(9), r = nodes.map((i) => V.sub(X(i), c));
    r.forEach((q, k) => { const d = V.dot(q, q); for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) I[3 * a + b] += w[k] * ((a === b ? d : 0) - q[a] * q[b]); });
    const { inv, lost } = pinv3(I);
    return { W: s, c, r, inv, lost };
  }
  /* keep the coupled set small: a prescribed or sprung average ties all its nodes together in one dense block */
  function thin(sys, W, most) {
    if (W.nodes.length <= most) return W;
    const n = W.nodes.length, lo = [1e99, 1e99, 1e99], hi = [-1e99, -1e99, -1e99];
    for (const i of W.nodes) { const x = sys.xOf(i); for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], x[a]); hi[a] = Math.max(hi[a], x[a]); } }
    let cell = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / Math.sqrt(most), out;
    for (let tries = 0; tries < 12; tries++) {
      const M = new Map(); for (let k = 0; k < n; k++) { const x = sys.xOf(W.nodes[k]), key = x.map((v, a) => Math.floor((v - lo[a]) / cell)).join(); let q = M.get(key); if (!q) M.set(key, (q = { best: -1, i: 0, w: 0 })); q.w += W.w[k]; if (Math.abs(W.w[k]) > q.best) { q.best = Math.abs(W.w[k]); q.i = W.nodes[k]; } }
      out = M; if (M.size <= most) break; cell *= 1.25;
    }
    const q = [...out.values()].filter((v) => Math.abs(v.w) > 0);
    return { nodes: q.map((v) => v.i), w: q.map((v) => v.w) };
  }
  /* rows of the deformable remote point: its six motions as averages over the scope */
  function averageRows(S, p, nodes, w) {
    const rows = [[], [], [], [], [], []], d = V.sub(p, S.c);
    nodes.forEach((i, k) => {
      const r = S.r[k], wk = w[k], rot = [0, 0, 0, 0, 0, 0, 0, 0, 0]; // rotation = inv * w * (r x u)
      const sk = [0, -r[2], r[1], r[2], 0, -r[0], -r[1], r[0], 0];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { let v = 0; for (let c = 0; c < 3; c++) v += S.inv[3 * a + c] * sk[3 * c + b]; rot[3 * a + b] = v * wk; }
      for (let b = 0; b < 3; b++) {
        rows[3].push([i, b, rot[b]]); rows[4].push([i, b, rot[3 + b]]); rows[5].push([i, b, rot[6 + b]]);
        const c = [rot[3 + b] * d[2] - rot[6 + b] * d[1], rot[6 + b] * d[0] - rot[b] * d[2], rot[b] * d[1] - rot[3 + b] * d[0]];
        for (let a = 0; a < 3; a++) rows[a].push([i, b, c[a] + (a === b ? wk / S.W : 0)]);
      }
    });
    return rows;
  }
  function averagePoint(sys, node, p, W, eqn) {
    const S = spread((i) => sys.xOf(i), W.nodes, W.w);
    const rot = W.nodes.every((i) => sys.ndOf(i) === 6);
    const rows = averageRows(S, p, W.nodes, W.w);
    /* directions the translations can't define (one node, or nodes on a line) come from the nodes' own rotations when they have them */
    if (rot && S.lost.length) W.nodes.forEach((i, k) => { for (const a of S.lost) for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) { const v = (a[x] * a[y] * W.w[k]) / S.W; rows[3 + x].push([i, 3 + y, v]); } });
    const fix = { kind: 'avg', node, p, nodes: W.nodes, w: W.w };
    for (let c = 0; c < 6; c++) {
      const keep = rows[c].filter((a) => a[1] < sys.ndOf(a[0]) && (sys.large || Math.abs(a[2]) > 1e-15));
      eqn([[node, c, 1], ...keep.map((a) => [a[0], a[1], -a[2]])], null, null, [node, c], sys.large ? { ...fix, c } : null);
    }
  }
  function rigidLink(sys, node, p, nodes, eqn) {
    for (const i of nodes) {
      const r = V.sub(sys.xOf(i), p), nd = sys.ndOf(i), nl = (c) => (sys.large ? { kind: 'rigid', node, i, r, c } : null);
      // u_i = u_p + th x r
      const th = [[[4, r[2]], [5, -r[1]]], [[5, r[0]], [3, -r[2]]], [[3, r[1]], [4, -r[0]]]];
      for (let c = 0; c < Math.min(3, nd); c++) {
        const T = [[i, c, 1], [node, c, -1]];
        if (sys.large) { T.push([node, 3, 0], [node, 4, 0], [node, 5, 0]); for (const [d, v] of th[c]) T[2 + d - 3 + 0][2] = -v; } else for (const [d, v] of th[c]) if (Math.abs(v) > 0) T.push([node, d, -v]);
        eqn(T, null, null, [i, c], nl(c));
      }
      if (nd === 6) for (let c = 3; c < 6; c++) eqn([[i, c, 1], [node, c, -1]], null, null, [i, c]);
    }
  }
  /* helper node that stands for a scope. need: 'motion' (its displacement is used) */
  function attach(sys, scope, behave, at, eqn, o) {
    const p0 = pick(sys, scope); o = o || {};
    if (p0.nodes.length === 1 && !at && (sys.ndOf(p0.nodes[0]) === 6 || o.trans)) return p0.nodes[0];
    let W = FE.weights(sys, p0); const c = centre(sys, W).c, p = at && at.length === 3 ? at.map(Number) : c, node = sys.addNode(p, 6, -1), rigid = behave === 'rigid';
    if (rigid) rigidLink(sys, node, p, [...p0.nodes], eqn);
    else { const n0 = W.nodes.length; W = thin(sys, W, 700); if (W.nodes.length < n0) sys.log.push(`${o.name || 'A remote point'} averages over ${W.nodes.length} of ${n0} nodes to keep the equations sparse.`); averagePoint(sys, node, p, W, eqn); }
    const L = { node, p, nodes: rigid ? [...p0.nodes] : W.nodes, rigid, c }; sys.links.push(L); sys.pilots.push(L);
    return node;
  }
  /* rotations of a remote point that nothing can resist: a rigid link to one node or to nodes on a line, and out-of-plane motion in 2D */
  function pinLoosePilots(sys, eqn) {
    for (const L of sys.links) {
      const flat = L.nodes.every((i) => sys.ndOf(i) === 2);
      if (flat) for (const c of [2, 3, 4]) eqn([[L.node, c, 1]], null, null, [L.node, c]);
      if (!L.rigid || L.nodes.some((i) => sys.ndOf(i) === 6)) continue;
      const S = spread((i) => sys.xOf(i), L.nodes, L.nodes.map(() => 1)); let lost = S.lost;
      const far = L.nodes.length === 1 ? V.sub(sys.xOf(L.nodes[0]), L.p) : null;
      if (far && V.len(far) > 1e-9) lost = [V.unit(far)]; // one node off the point still resists two rotations
      if (!flat) for (const a of lost) eqn([[L.node, 3, a[0]], [L.node, 4, a[1]], [L.node, 5, a[2]]], null, null);
    }
  }

  /* ==================================================================== loads: each becomes a term that adds itself to a full vector */
  function gather(X, b, e, xe) { const n = b.npe, s = e * n; for (let i = 0; i < n; i++) { const q = 3 * b.conn[s + i]; xe[3 * i] = X[q]; xe[3 * i + 1] = X[q + 1]; xe[3 * i + 2] = X[q + 2]; } return xe; }
  FE.gather = gather;
  /* put a nodal 3-vector on the dofs a node has */
  const put = (sys, out, i, x, y, z) => { const d = sys.off[i], k = sys.nd[i]; if (!k) return; out[d] += x; out[d + 1] += y; if (k > 2) out[d + 2] += z; };
  FE.put = put;
  /* a load whose shape never changes: three unit vectors times three time functions */
  function separable(sys, l, comps, make) {
    let base = null;
    const pack = (f) => { let n = 0; for (let i = 0; i < f.length; i++) if (f[i]) n++; const i = new Int32Array(n), v = new Float64Array(n); n = 0; for (let k = 0; k < f.length; k++) if (f[k]) { i[n] = k; v[n++] = f[k]; } return { i, v }; };
    sys.terms.push({ id: l.id, l, phase: +l.phase || 0, add(out, t, r, f, s) {
      const c = comps(t, f, r); if (!c.some((v) => v)) return;
      if (!base) base = c.map((_, k) => { const q = new Float64Array(sys.nf); make(k, q); return pack(q); });
      for (let k = 0; k < c.length; k++) { const a = c[k] * s; if (a) { const b = base[k]; for (let j = 0; j < b.i.length; j++) out[b.i[j]] += a * b.v[j]; } }
    } });
  }
  const general = (sys, l, add, more) => sys.terms.push(Object.assign({ id: l.id, l, phase: +l.phase || 0, add }, more));
  const thOf = (sys, partId) => { const b = sys.blocks.find((q) => q.part.id === partId); return b ? b.o : {}; };
  /* spread a force over whatever was picked: fn(x, n, dA) -> force density; s = total measure is returned */
  function spreadOver(sys, scope, cb) {
    const X = sys.mesh.X; let tot = 0;
    const sc = items(sys.doc, scope);
    for (const s of sc) {
      const p = pick(sys, s), o = s && s.items ? thOf(sys, s.items[0][0]) : {};
      if (p.facets.length) { const axi = o.flat === 'axi', th = o.flat ? o.th || 1 : 1; eachFacetGP(X, p.facets, (x, n, w, N, q, g, e, k) => { const a = w * (axi ? 2 * Math.PI * x[0] : th); tot += a; cb(x, n, a, N, q, g.conn, e * k, k); }); }
      else if (p.lines.length) { const axi = o.flat === 'axi', th = o.flat ? o.th || 1 : 1; eachLineGP(X, p.lines, (x, t, w, N, q, g, e, k) => { const a = w * (axi ? 2 * Math.PI * x[0] : th); tot += a; cb(x, t, a, N, q, g.conn, e * k, k); }); }
      else if (p.elems && p.elems.length) {
        const has = new Set(p.parts);
        for (const b of sys.blocks) if (has.has(b.part.id)) { const xe = new Float64Array(3 * b.npe), be = new Float64Array(3 * b.npe), fe = new Float64Array(b.m); for (let e = 0; e < b.ne; e++) { gather(X, b, e, xe); const v = TR.el.vol(b.type, xe, b.o); tot += v; cb(null, null, v, null, 0, b, e, 0, xe, be, fe); } }
      } else for (const i of p.nodes) { tot += 1; cb(sys.xOf(i), [0, 0, 0], 1, [1], 0, [i], 0, 1); }
    }
    return tot;
  }
  function vectorLoad(sys, l, perMeasure) {
    const cs = TR.csys(sys.doc, l.cs); let tot = 0;
    const local = cs.type === 'cyl', spatial = spatialVec(l) || (local && perMeasure);
    if (!perMeasure) { tot = spreadOver(sys, l.scope, () => {}); if (!tot) return; }
    const s0 = perMeasure ? 1 : 1 / tot, R0 = local ? FE.axesAt(cs, FE.scopeCentre(sys, l.scope)) : cs.R;
    const lay = (out, val) => spreadOver(sys, l.scope, (x, n, a, N, q, conn, s, k, xe, be, fe) => {
      if (x) { const F = val(x); for (let i = 0; i < k; i++) { const c = N[q + i] * a * s0; put(sys, out, conn[s + i], c * F[0], c * F[1], c * F[2]); } }
      else { const b = conn, e = s; for (let i = 0; i < b.npe; i++) { const F = val([xe[3 * i], xe[3 * i + 1], xe[3 * i + 2]]); for (let c = 0; c < 3; c++) be[3 * i + c] = F[c] * s0; } fe.fill(0); TR.el.body(b.type, xe, be, b.o, fe); for (let i = 0; i < b.m; i++) out[b.dofs[e * b.m + i]] += fe[i]; }
    });
    if (spatial) general(sys, l, (out, t, r, f, s) => lay(out, (x) => V.mul(rvec(l, t, x, f, local ? FE.axesAt(cs, x) : cs.R, r), s)));
    else separable(sys, l, (t, f, r) => rvec(l, t, [0, 0, 0], f, R0, r), (k, out) => lay(out, () => [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]));
  }
  /* force and moment at a point spread over nodes in proportion to their weights */
  FE.wrench = function (X, nodes, w, p, F, M, put3) {
    const S = spread(X, nodes, w), m = V.add(M, V.cross(V.sub(p, S.c), F)), a = TR.mv(S.inv, m);
    nodes.forEach((i, k) => { const r = S.r[k], q = V.cross(a, r), wk = w[k]; put3(i, wk * (F[0] / S.W + q[0]), wk * (F[1] / S.W + q[1]), wk * (F[2] / S.W + q[2])); });
    return { S, m };
  };
  function wrenchLoad(sys, l, isMoment, eqn) {
    const p0 = pick(sys, l.scope), W = FE.weights(sys, p0), at = !isMoment && l.at && l.at.length === 3 ? l.at.map(Number) : centre(sys, W).c, cs = TR.csys(sys.doc, l.cs), R = cs.type === 'cyl' ? FE.axesAt(cs, at) : cs.R;
    const val = (t, f, r) => rvec(l, t, at, f, R, r);
    if (l.behave === 'rigid' && p0.nodes.length > 1) {
      const node = attach(sys, l.scope, 'rigid', at, eqn, { name: l.name });
      return separable(sys, l, val, (k, out) => { out[sys.off[node] + (isMoment ? 3 : 0) + k] = 1; });
    }
    /* nodes with rotations take a moment directly */
    const rot = W.nodes.every((i) => sys.ndOf(i) === 6), tot = W.w.reduce((a, b) => a + b, 0);
    if (isMoment && rot) return separable(sys, l, val, (k, out) => W.nodes.forEach((i, j) => { out[sys.off[i] + 3 + k] += W.w[j] / tot; }));
    const S = spread((i) => sys.xOf(i), W.nodes, W.w);
    if (S.lost.length && (isMoment || V.len(V.sub(at, S.c)) > 1e-9)) sys.warn(`“${l.name}” is on ${W.nodes.length === 1 ? 'a single point' : 'a straight edge'} of a solid, which can’t take a moment about every axis. Apply it to a face.`);
    const E = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], Z = [0, 0, 0];
    if (sys.large && !isMoment) { // the arm turns with the part
      const x0 = W.nodes.map((i) => sys.xOf(i)), arm = V.sub(at, S.c);
      return general(sys, l, (out, t, r, f, s, u) => {
        const cur = u ? (i) => { const x = sys.xOf(i), d = sys.off[i]; return [x[0] + u[d], x[1] + u[d + 1], x[2] + (sys.nd[i] > 2 ? u[d + 2] : 0)]; } : (i) => sys.xOf(i);
        const Q = u ? bestRot(x0, W.nodes.map(cur), W.w) : [1, 0, 0, 0, 1, 0, 0, 0, 1], c = spread(cur, W.nodes, W.w).c;
        FE.wrench(cur, W.nodes, W.w, V.add(c, TR.mv(Q, arm)), V.mul(val(t, f, r), s), Z, (i, x, y, z) => put(sys, out, i, x, y, z));
      }, { follow: true });
    }
    separable(sys, l, val, (k, out) => FE.wrench((i) => sys.xOf(i), W.nodes, W.w, at, isMoment ? Z : E[k], isMoment ? E[k] : Z, (i, x, y, z) => put(sys, out, i, x, y, z)));
  }
  /* least-squares rotation between two point sets */
  function bestRot(a, b, w) {
    let s = 0; const ca = [0, 0, 0], cb = [0, 0, 0]; a.forEach((p, k) => { s += w[k]; for (let c = 0; c < 3; c++) { ca[c] += w[k] * p[c]; cb[c] += w[k] * b[k][c]; } }); for (let c = 0; c < 3; c++) { ca[c] /= s; cb[c] /= s; }
    let R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let it = 0; it < 20; it++) {
      const I = new Float64Array(9), m = [0, 0, 0];
      a.forEach((p, k) => { const r = TR.mv(R, V.sub(p, ca)), d = V.sub(b[k], cb), q = V.cross(r, d), l = V.dot(r, r); for (let i = 0; i < 3; i++) { m[i] += w[k] * q[i]; for (let j = 0; j < 3; j++) I[3 * i + j] += w[k] * ((i === j ? l : 0) - r[i] * r[j]); } });
      const v = TR.mv(pinv3(I).inv, m); R = mm3(FE.expRot(v), R); if (V.len(v) < 1e-12) break;
    }
    return R;
  }
  const inertial = (sys, l, dens, spec) => sys.bodyLoad(l, dens, spec);
  const bodySet = (sys, l) => { const s = FE.plain(sys.doc, l.scope); if (!l.scope || !s || s.kind === 'all') return null; return new Set(s.items.map((i) => i[0])); };

  const LOAD = {
    force(sys, l) { vectorLoad(sys, l, false); },
    linePressure(sys, l) { vectorLoad(sys, l, true); },
    remoteForce(sys, l, eqn) { wrenchLoad(sys, l, false, eqn); },
    moment(sys, l, eqn) { wrenchLoad(sys, l, true, eqn); },
    pressure(sys, l) {
      const vec = l.dirBy === 'vector', d = V.unit(l.dir || [0, 0, -1]), spatial = TR.isSpatial(l.p);
      const sc = items(sys.doc, l.scope).map((s) => ({ s, p: pick(sys, s) })), facets = sc.flatMap((q) => q.p.facets);
      const edges = sc.filter((q) => !q.p.facets.length && q.p.lines.length).flatMap((q) => q.p.lines.map((ln) => { const o = thOf(sys, q.s.items[0][0]); return { l: ln, side: lineSides(sys, ln, q.s.items[0][0]), axi: o.flat === 'axi', th: o.flat ? o.th || 1 : 1 }; }));
      const lay = (out, val) => {
        eachFacetGP(sys.mesh.X, facets, (x, n, w, N, q, g, e, k) => { const p = val(x) * w, v = vec ? d : [-n[0], -n[1], -n[2]]; for (let i = 0; i < k; i++) { const c = p * N[q + i]; put(sys, out, g.conn[e * k + i], c * v[0], c * v[1], c * v[2]); } });
        for (const E of edges) eachLineGP(sys.mesh.X, [E.l], (x, a, w, N, q, g, e, k) => { const n = E.side(e, a), p = val(x) * w * E.th * (E.axi ? 2 * Math.PI * x[0] : 1), v = vec ? d : [-n[0], -n[1], -n[2]]; for (let i = 0; i < k; i++) { const c = p * N[q + i]; put(sys, out, g.conn[e * k + i], c * v[0], c * v[1], c * v[2]); } });
      };
      const more = !vec && sys.large ? { press: { facets, edges, p: (t, r, f, x) => rval(l.p, t, x, f, r) } } : null, n0 = sys.terms.length;
      if (spatial) general(sys, l, (out, t, r, f, s) => lay(out, (x) => s * rval(l.p, t, x, f, r)));
      else separable(sys, l, (t, f, r) => [rval(l.p, t, [0, 0, 0], f, r)], (k, out) => lay(out, () => 1));
      Object.assign(sys.terms[n0], more);
    },
    hydro(sys, l) {
      const d = V.unit(l.dir || [0, 0, -1]), s0 = l.surf || [0, 0, 0], g = (l.rho || 0) * (l.g || 0), facets = pick(sys, l.scope).facets;
      const val = (x) => g * Math.max(0, V.dot(V.sub(x, s0), d));
      const n0 = sys.terms.length;
      separable(sys, l, (t, f, r) => [r], (k, out) => eachFacetGP(sys.mesh.X, facets, (x, n, w, N, q, gr, e, kk) => { const p = val(x) * w; for (let i = 0; i < kk; i++) { const c = p * N[q + i]; put(sys, out, gr.conn[e * kk + i], -c * n[0], -c * n[1], -c * n[2]); } }));
      if (sys.large) sys.terms[n0].press = { facets, edges: [], p: (t, r, f, x) => r * val(x) };
    },
    /* a pin pushing on a hole: only the side it leans on carries load, in proportion to the area seen along the push */
    bearing(sys, l) {
      const cs = TR.csys(sys.doc, l.cs), sc = items(sys.doc, l.scope), axis = new Map();
      for (const s of sc) { const f = gface(sys, s), p = pick(sys, s), a = f && f.axis ? f.axis : FE.fitCylinder(sys.mesh.X, p.facets); axis.set(s, { p, d: a ? V.unit(a.d) : null }); }
      general(sys, l, (out, t, r, f, sgn) => {
        const F = V.mul(rvec(l, t, [0, 0, 0], f, cs.R, r), sgn); if (!V.len(F)) return;
        for (const pass of ['radial', 'axial']) {
          let tot = 0; const jobs = [];
          for (const s of sc) { const q = axis.get(s), ax = q.d, Fa = ax ? V.mul(ax, V.dot(F, ax)) : [0, 0, 0], G = pass === 'axial' ? Fa : V.sub(F, Fa); if (V.len(G) < 1e-12 * V.len(F)) continue; const u = V.unit(G); jobs.push([q, G, u]); eachFacetGP(sys.mesh.X, q.p.facets, (x, n, w) => { tot += pass === 'axial' ? w : w * Math.max(0, -V.dot(n, u)); }); }
          if (!tot) continue;
          for (const [q, G, u] of jobs) eachFacetGP(sys.mesh.X, q.p.facets, (x, n, w, N, s0, g, e, k) => { const a = (pass === 'axial' ? w : w * Math.max(0, -V.dot(n, u))) / tot; if (a) for (let i = 0; i < k; i++) { const c = a * N[s0 + i]; put(sys, out, g.conn[e * k + i], c * G[0], c * G[1], c * G[2]); } });
        }
      });
    },
    gravity(sys, l) { const d = V.unit(l.dir || [0, 0, -1]); inertial(sys, l, (t, f, r) => V.mul(d, r * TR.g0)); },
    /* the part is being accelerated, so its own mass pushes the other way */
    accel(sys, l) { const R = TR.csys(sys.doc, l.cs).R; inertial(sys, l, (t, f, r) => V.mul(rvec(l, t, [0, 0, 0], f, R, r), -1)); },
    rotvel(sys, l) {
      const d = V.unit(l.dir || [0, 0, 1]), o = l.o || [0, 0, 0];
      inertial(sys, l, (t, f, r) => { const w = TR.val(l.w, t, 0, 0, 0, f), s = timed(l.w) ? 1 : r; return [w * w * s, 0, 0]; }, { only: bodySet(sys, l), n: 1, moves: true, b: (x, k, b) => { const p = V.sub(x, o), a = V.dot(p, d); for (let c = 0; c < 3; c++) b[c] = p[c] - a * d[c]; } });
    },
    rotacc(sys, l) {
      const d = V.unit(l.dir || [0, 0, 1]), o = l.o || [0, 0, 0];
      inertial(sys, l, (t, f, r) => [rval(l.a, t, [0, 0, 0], f, r), 0, 0], { only: bodySet(sys, l), n: 1, moves: true, b: (x, k, b) => { const q = V.cross(d, V.sub(x, o)); b[0] = -q[0]; b[1] = -q[1]; b[2] = -q[2]; } });
    },
    /* motion relative to the shaken base: every mass feels the opposite acceleration */
    baseExc(sys, l) { const d = V.unit(l.dir || [0, 0, 1]); let v = null; general(sys, l, (out, t, r, f, s) => { const a = -s * TR.val(l.a, t, 0, 0, 0, f); if (!v) v = sys.Mmul(sys.influence(d)); for (let i = 0; i < v.length; i++) out[i] += a * v[i]; }); },
    bolt() {}, tempLoad() {}
  };
  FE.LOAD = LOAD;

  /* ==================================================================== temperature */
  function setupTemperature(sys, loads) {
    const { doc, mesh, analysis, ctx } = sys, tl = loads.filter((l) => l.kind === 'tempLoad');
    const from = analysis.from && ctx && ctx.results && ctx.results[analysis.from], sets = from && from.sets && from.sets.length && from.sets[0].T ? from.sets : null;
    let use = sets;
    if (sets && sets[0].T.length !== mesh.nn) { sys.warn('The temperatures come from a different mesh, so they were not used. Solve the thermal analysis again.'); use = null; }
    if (!tl.length && !use) { sys.temp = () => null; return; }
    sys.hasTemp = true;
    const refs = new Float64Array(mesh.nn).fill(295.15); for (const b of sys.blocks) for (let i = 0; i < b.conn.length; i++) if (b.conn[i] < mesh.nn) refs[b.conn[i]] = b.Tref;
    const jobs = tl.map((l) => ({ l, nodes: pick(sys, l.scope && FE.plain(doc, l.scope) ? l.scope : { kind: 'all' }).nodes }));
    const follow = use && analysis.set && analysis.set.steps > 1 && use.length > 1 && use[use.length - 1].t != null && analysis.set.endTimes;
    sys.tempVaries = tl.some((l) => timed(l.T)) || !!follow;
    let last = null, key = null;
    sys.temp = function (t, ramp, freq) {
      const k = t + '|' + ramp; if (k === key) return last;
      const T = Float64Array.from(refs);
      if (use) {
        let a = use[use.length - 1].T, b = null, w = 0;
        if (follow) { let i = 0; while (i < use.length - 1 && use[i + 1].t <= t) i++; a = use[i].T; if (i < use.length - 1 && t > use[i].t) { b = use[i + 1].T; w = (t - use[i].t) / (use[i + 1].t - use[i].t); } }
        const r = follow ? 1 : ramp; for (let i = 0; i < T.length; i++) { const v = b ? a[i] * (1 - w) + b[i] * w : a[i]; T[i] += r * (v - T[i]); }
      }
      for (const { l, nodes } of jobs) { const r = timed(l.T) ? 1 : ramp; for (const i of nodes) { const v = TR.val(l.T, t, mesh.X[3 * i], mesh.X[3 * i + 1], mesh.X[3 * i + 2], freq); T[i] = refs[i] + r * (v - refs[i]); } }
      key = k; last = T; return T;
    };
  }

  /* ==================================================================== connections other than contact */
  const CONN = {
    joint(sys, c, eqn) {
      const wa = c.ground ? null : FE.weights(sys, pick(sys, c.a)), wb = FE.weights(sys, pick(sys, c.b)), sum = (w) => w.w.reduce((a, b) => a + Math.abs(b), 0);
      const p = centre(sys, wa && sum(wa) < sum(wb) * 0.999 ? wa : wb).c;
      let ax = c.axis && c.axis.length === 3 && V.len(c.axis) > 0 ? V.unit(c.axis) : null;
      if (!ax) for (const s of [c.a, c.b]) { const q = FE.plain(sys.doc, s); if (ax || !q || q.kind !== 'face') continue; for (const it of items(sys.doc, s)) { const f = gface(sys, it), cy = f ? f.type === 'cylinder' && f.axis : FE.fitCylinder(sys.mesh.X, pick(sys, it).facets); if (cy) { ax = V.unit(cy.d); const w = V.sub(p, cy.o), s0 = V.sub(w, V.mul(ax, V.dot(w, ax))); for (let k = 0; k < 3; k++) p[k] -= s0[k]; break; } if (!ax && f && f.n) ax = V.unit(f.n); } }
      if (!ax && sys.is2D) ax = [0, 0, 1];
      if (!ax) { ax = [0, 0, 1]; if (!['fixed', 'spherical'].includes(c.type)) sys.warn(`“${c.name}” has no axis, so global Z was used.`); }
      const A = c.ground ? -1 : attach(sys, c.a, c.behave, p, eqn, { name: c.name }), B = attach(sys, c.b, c.behave, p, eqn, { name: c.name }), e1 = V.perp(ax), e2 = V.cross(ax, e1);
      const Tr = { fixed: [ax, e1, e2], revolute: [ax, e1, e2], cylindrical: [e1, e2], translational: [e1, e2], spherical: [ax, e1, e2], planar: [ax], universal: [ax, e1, e2] }[c.type] || [];
      const Ro = { fixed: [ax, e1, e2], revolute: [e1, e2], cylindrical: [e1, e2], translational: [ax, e1, e2], spherical: [], planar: [e1, e2], universal: [ax] }[c.type] || [];
      sys.owners[c.id] = { joint: true, c: p, B };
      const row = (dirs, b) => { for (const a of dirs) { const T = []; for (let k = 0; k < 3; k++) if (sys.large && A >= 0) { T.push([B, k, 0], [B, 3 + k, 0], [A, k, 0], [A, 3 + k, 0]); } if (T.length) { for (const q of T) if (q[1] >= b && q[1] < b + 3) q[2] = a[q[1] - b] * (q[0] === B ? 1 : -1); } else for (let k = 0; k < 3; k++) if (Math.abs(a[k]) > 1e-12) { T.push([B, b + k, a[k]]); if (A >= 0) T.push([A, b + k, -a[k]]); } eqn(T, null, c.id, null, sys.large && A >= 0 ? { kind: 'joint', A, B, a, b } : null); } };
      row(Tr, 0); row(Ro, 3);
    },
    spring(sys, c, eqn) {
      const B = attach(sys, c.b, 'deform', null, eqn, { trans: true, name: c.name }), A = c.ground ? -1 : attach(sys, c.a, 'deform', null, eqn, { trans: true, name: c.name });
      const pb = sys.xOf(B), pa = c.ground ? (c.gp || [0, 0, 0]).map(Number) : sys.xOf(A), d = V.sub(pb, pa), L = V.len(d);
      if (L < 1e-9) return void sys.warn(`“${c.name}” joins two points at the same place, so it has no direction. It was skipped.`);
      const e = V.unit(d), at = [], n = A < 0 ? 3 : 6; for (let k = 0; k < 3; k++) at.push([B, k]); if (A >= 0) for (let k = 0; k < 3; k++) at.push([A, k]);
      const g = [e[0], e[1], e[2], -e[0], -e[1], -e[2]], K = new Float64Array(n * n), C = new Float64Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { K[i * n + j] = (+c.k || 0) * g[i] * g[j]; C[i * n + j] = (+c.c || 0) * g[i] * g[j]; }
      const S = { c, A, B, pa, L, e, k: +c.k || 0, F0: +c.preload || 0, kind: springKind(c) }; sys.springs.push(S);
      sys.extras.push({ owner: c.id, at, K, C: c.c ? C : null, tag: 'spring', S, nl: sys.large || S.kind !== 'both' }); sys.owners[c.id] = { spring: S };
      if (S.F0) sys.terms.push({ id: c.id, l: c, phase: 0, nl: sys.large || S.kind !== 'both', add(out, t, r, f, s) { const q = -S.F0 * r * s; put(sys, out, B, q * e[0], q * e[1], q * e[2]); if (A >= 0) put(sys, out, A, -q * e[0], -q * e[1], -q * e[2]); } });
    },
    beamConn(sys, c, eqn) {
      const A = attach(sys, c.a, 'rigid', null, eqn, { name: c.name }), B = attach(sys, c.b, 'rigid', null, eqn, { name: c.name }), pa = sys.xOf(A), pb = sys.xOf(B), mat = sys.doc.materials.find((m) => m.id === c.mat) || sys.doc.materials[0];
      if (V.len(V.sub(pb, pa)) < 1e-9) return void sys.warn(`“${c.name}” joins two points at the same place, so it has no length. It was skipped.`);
      const r = +c.r || 0.005, a = Math.PI * r * r, I = (a * r * r) / 4, xe = Float64Array.from([...pa, ...pb]), o = { sec: { A: a, Iy: I, Iz: I, J: 2 * I, ky: 0.9, kz: 0.9, cy: r, cz: r }, up: V.perp(V.unit(V.sub(pb, pa))) };
      const K = new Float64Array(144), M = new Float64Array(144); TR.el.K('beam2', xe, mat, o, K); TR.el.M('beam2', xe, mat, o, M);
      const at = []; for (const q of [A, B]) for (let k = 0; k < 6; k++) at.push([q, k]);
      sys.extras.push({ owner: c.id, at, K, M, tag: 'beam', nl: sys.large, mass: a * V.len(V.sub(pb, pa)) * (mat.rho || 0), xe, mat, o }); sys.owners[c.id] = { beam: true, A, B, xe, mat, o };
    },
    pointMass(sys, c, eqn) {
      const node = attach(sys, c.a, c.behave, c.at, eqn, { trans: !(c.Ix || c.Iy || c.Iz), name: c.name }), six = sys.ndOf(node) === 6, n = six ? 6 : 3, M = new Float64Array(n * n), at = [];
      for (let k = 0; k < n; k++) { at.push([node, k]); M[k * n + k] = k < 3 ? +c.m || 0 : +[c.Ix, c.Iy, c.Iz][k - 3] || 0; }
      sys.extras.push({ owner: c.id, at, K: null, M, tag: 'mass', node, m: +c.m || 0 });
    }
  };
    const springKind = (c) => (['tension', 'compression'].includes(c.works) ? c.works : 'both');

  /* ==================================================================== bolt pretension
     The shank is cut between two layers of elements. Nodes on the cut are doubled and tied by  u_top - u_bottom + d * axis = 0,
     where d is one extra unknown: the shortening of the shank. A force on d is the preload; fixing d locks the bolt. */
  function cutBolt(sys, l, eqn) {
    const { doc, mesh } = sys, sc = FE.plain(doc, l.scope); if (FE.empty(doc, l.scope)) return void sys.warn(`“${l.name}” isn’t applied to anything, so it was skipped.`);
    const partId = sc.items[0][0], part = partOf(doc, partId), X = mesh.X, blocks = sys.blocks.filter((b) => b.part.id === partId && b.E.dim === 3);
    if (!blocks.length) return void sys.warn(`“${l.name}” needs a solid bolt, so it was skipped.`);
    let axis, o, r = Infinity, lo = Infinity, hi = -Infinity;
    if (sc.kind === 'face') {
      const p = pick(sys, l.scope), f = gface(sys, { kind: 'face', items: [sc.items[0]] }), a = f && f.type === 'cylinder' && f.axis ? { o: f.axis.o, d: f.axis.d, r: f.r } : FE.fitCylinder(X, p.facets);
      if (!a) return void sys.warn(`“${l.name}” needs the round face of the bolt shank, so it was skipped.`);
      axis = V.unit(a.d); o = a.o; r = a.r * 1.02; for (const i of p.nodes) { const s = V.dot(V.sub(sys.xOf(i), o), axis); lo = Math.min(lo, s); hi = Math.max(hi, s); }
    } else {
      const nodes = mesh.partNodes[partId], c = [0, 0, 0]; for (const i of nodes) for (let k = 0; k < 3; k++) c[k] += X[3 * i + k] / nodes.length; o = c;
      const gp = sys.geom && (sys.geom.parts || []).find((q) => q.id === partId), cyl = gp && (gp.faces || []).filter((f) => f.type === 'cylinder' && f.axis).sort((a, b) => b.area - a.area)[0];
      if (l.axis && V.len(l.axis) > 0) axis = V.unit(l.axis); else if (cyl) { axis = V.unit(cyl.axis.d); o = cyl.axis.o; r = cyl.r * 1.02; }
      else { const b = [1e99, 1e99, 1e99], t = [-1e99, -1e99, -1e99]; for (const i of nodes) for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], X[3 * i + k]); t[k] = Math.max(t[k], X[3 * i + k]); } const s = V.sub(t, b), k = s.indexOf(Math.max(...s)); axis = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]; }
      const range = cyl && !(l.axis && V.len(l.axis) > 0) && cyl.id != null ? pick(sys, { kind: 'face', items: [[partId, cyl.id]] }).nodes : nodes;
      for (const i of range) { const s = V.dot(V.sub(sys.xOf(i), o), axis); lo = Math.min(lo, s); hi = Math.max(hi, s); }
    }
    const mid = (lo + hi) / 2 + 1e-7 * (hi - lo);
    const above = new Set(), below = new Set(), side = blocks.map((b) => {
      const s = new Int8Array(b.ne);
      for (let e = 0; e < b.ne; e++) { const c = [0, 0, 0]; for (let i = 0; i < b.E.nc; i++) { const q = 3 * b.conn[e * b.npe + i]; for (let k = 0; k < 3; k++) c[k] += X[q + k] / b.E.nc; } const d = V.sub(c, o), h = V.dot(d, axis), rr = V.len(V.sub(d, V.mul(axis, h))); if (rr > r || h < lo - 1e-9 || h > hi + 1e-9) { s[e] = 0; continue; } s[e] = h > mid ? 1 : -1; }
      return s;
    });
    blocks.forEach((b, k) => { for (let e = 0; e < b.ne; e++) if (side[k][e]) { const S = side[k][e] > 0 ? above : below; for (let i = 0; i < b.npe; i++) S.add(b.conn[e * b.npe + i]); } });
    const cut = [...above].filter((i) => below.has(i));
    if (cut.length < 3) return void sys.warn(`“${l.name}”: the mesh along the shank is too coarse to cut. Use smaller elements there.`);
    const twin = new Map(); for (const i of cut) twin.set(i, sys.addNode(sys.xOf(i), 3, sys.partIdx[i]));
    blocks.forEach((b, k) => { b.conn = Int32Array.from(b.conn); for (let e = 0; e < b.ne; e++) if (side[k][e] > 0) for (let i = 0; i < b.npe; i++) { const t = twin.get(b.conn[e * b.npe + i]); if (t !== undefined) b.conn[e * b.npe + i] = t; } });
    const node = sys.addNode(o, 1, -1), B = { l, node, axis, cut, locked: null, load: l.define === 'torque' ? (+l.torque || 0) / ((+l.nut || 0.2) * (+l.dia || 0.01)) : +l.F || 0, adj: l.define === 'adjust' ? +l.adj || 0 : null, name: l.name, part: part.name };
    for (const [i, t] of twin) for (let k = 0; k < 3; k++) { const T = [[t, k, 1], [i, k, -1]]; if (Math.abs(axis[k]) > 1e-12) T.push([node, 0, axis[k]]); eqn(T, null, null, [t, k]); }
    B.eq = { on: B.adj != null };
    sys.bolts.push(B); sys.owners[l.id] = { bolt: B };
    if (B.adj != null) eqn([[node, 0, 1]], (t, rr) => B.adj * rr, l.id, [node, 0]);
    else sys.terms.push({ id: l.id, l, phase: 0, bolt: true, add(out, t, rr, f, s) { if (B.locked == null) out[sys.off[node]] += s * rr * B.load; } });
  }
  FE.SUPPORT = SUPPORT; FE.CONN = CONN;

  /* ==================================================================== elimination  u = T q + g */
  function eliminate(sys) {
    const nf = sys.nf, slave = new Int32Array(nf).fill(-1), rows = [], redundant = [], tolRel = 1e-9;
    /* rows[k] = {eq, s (slave dof), piv, L:[[j, factor]], d, a}  meaning u_s = sum a_i u_(d_i) + rhs'_k ; entries d may be slaves of later rows */
    const mark = new Map();
    for (let q = 0; q < sys.eqs.length; q++) {
      const E = sys.eqs[q];
      if (E.d.length === 1 && slave[E.d[0]] < 0) { slave[E.d[0]] = rows.length; rows.push({ eq: q, s: E.d[0], piv: E.c[0], L: null, d: NONE_I, a: NONE_F }); continue; }
      mark.clear(); let scale = 0; const todo = [];
      for (let i = 0; i < E.d.length; i++) { const d = E.d[i], v = E.c[i]; scale = Math.max(scale, Math.abs(v)); if (mark.has(d)) mark.set(d, mark.get(d) + v); else { mark.set(d, v); if (slave[d] >= 0) todo.push(slave[d]); } }
      let L = null;
      if (todo.length) { // replace slaves in the order they were made, so each is met once
        const heap = new Heap(todo), done = new Set();
        while (heap.a.length) {
          const j = heap.pop(); if (done.has(j)) continue; done.add(j);
          const R = rows[j], v = mark.get(R.s); mark.delete(R.s); if (!v) continue;
          (L = L || []).push([j, v]);
          for (let i = 0; i < R.d.length; i++) { const d = R.d[i], w = v * R.a[i]; if (mark.has(d)) mark.set(d, mark.get(d) + w); else { mark.set(d, w); if (slave[d] >= 0) heap.push(slave[d]); } }
        }
      }
      let best = -1, bv = 0; for (const [d, v] of mark) if (Math.abs(v) > bv) { bv = Math.abs(v); best = d; }
      if (bv <= tolRel * scale) { redundant.push({ eq: q, L }); continue; }
      if (E.pref >= 0) { const v = mark.get(E.pref); if (v !== undefined && Math.abs(v) >= 0.1 * bv) best = E.pref; }
      const piv = mark.get(best); mark.delete(best);
      const keep = []; for (const [d, v] of mark) if (sys.large ? v !== 0 || E.nlf : Math.abs(v) > 1e-14 * bv) keep.push(d, -v / piv);
      const d = new Int32Array(keep.length / 2), a = new Float64Array(keep.length / 2); for (let i = 0; i < d.length; i++) { d[i] = keep[2 * i]; a[i] = keep[2 * i + 1]; }
      slave[best] = rows.length; rows.push({ eq: q, s: best, piv, L, d, a });
    }
    /* resolve chains from the last row back, so every row ends in free dofs only */
    for (let k = rows.length - 1; k >= 0; k--) {
      const R = rows[k]; let any = false; for (let i = 0; i < R.d.length; i++) if (slave[R.d[i]] >= 0) { any = true; break; }
      if (!any) { R.td = R.d; R.ta = R.a; continue; }
      mark.clear();
      for (let i = 0; i < R.d.length; i++) { const d = R.d[i], v = R.a[i], j = slave[d]; if (j < 0) mark.set(d, (mark.get(d) || 0) + v); else { const Q = rows[j]; for (let m = 0; m < Q.td.length; m++) mark.set(Q.td[m], (mark.get(Q.td[m]) || 0) + v * Q.ta[m]); } }
      if (!sys.large) for (const [d, v] of mark) if (Math.abs(v) < 1e-15) mark.delete(d);
      R.td = Int32Array.from(mark.keys()); R.ta = Float64Array.from(mark.values());
    }
    sys.slave = slave; sys.rows = rows; sys.redundant = redundant;
  }
  const NONE_I = new Int32Array(0), NONE_F = new Float64Array(0);
  class Heap {
    constructor(a) { this.a = []; for (const v of a) this.push(v); }
    push(v) { const a = this.a; let i = a.length; a.push(v); while (i) { const p = (i - 1) >> 1; if (a[p] <= v) break; a[i] = a[p]; i = p; } a[i] = v; }
    pop() { const a = this.a, top = a[0], v = a.pop(), n = a.length; if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && a[c + 1] < a[c]) c++; if (a[c] >= v) break; a[i] = a[c]; i = c; } a[i] = v; } return top; }
  }
  function numberFree(sys) {
    const eq = new Int32Array(sys.nf); let n = 0;
    for (let d = 0; d < sys.nf; d++) eq[d] = sys.slave[d] < 0 ? n++ : sys.rows[sys.slave[d]].td.length ? -2 - sys.slave[d] : -1;
    sys.eqOf = eq; sys.n = n; sys.asm = null; sys.P = null; sys.version = (sys.version || 0) + 1;
    for (const R of sys.rows) { R.tq = new Int32Array(R.td.length); for (let i = 0; i < R.td.length; i++) R.tq[i] = eq[R.td[i]]; }
  }
  /* change the equations of large-rotation links to the current position. Returns true when the sparsity changed. */
  function relinearize(sys, u) {
    let any = false; const avg = new Map();
    for (const E of sys.eqs) if (E.nlf) { any = true; updateEq(sys, E, u, avg); }
    if (!any) return false;
    const old = sys.rows, oldSlave = sys.slave; eliminate(sys);
    let same = old.length === sys.rows.length; for (let k = 0; same && k < old.length; k++) { const a = old[k], b = sys.rows[k]; if (a.s !== b.s || a.td.length !== b.td.length) { same = false; break; } for (let i = 0; i < a.td.length; i++) if (a.td[i] !== b.td[i]) { same = false; break; } }
    if (same) { for (let k = 0; k < old.length; k++) { old[k].ta.set(sys.rows[k].ta); old[k].L = sys.rows[k].L; old[k].a = sys.rows[k].a; old[k].d = sys.rows[k].d; old[k].piv = sys.rows[k].piv; } sys.rows = old; sys.slave = oldSlave; return false; }
    numberFree(sys); return true;
  }
  function pilotState(sys, node, u) { const d = sys.off[node]; return { u: [u[d], u[d + 1], u[d + 2]], th: [u[d + 3], u[d + 4], u[d + 5]] }; }
  function updateEq(sys, E, u, avg) {
    const N = E.nlf, T = E.T;
    if (N.kind === 'rigid') {
      const { th } = pilotState(sys, N.node, u), x = TR.mv(FE.expRot(th), N.r), H = FE.spinMap(th), c = N.c, a = (c + 1) % 3, b = (c + 2) % 3;
      // d(u_i)_c = du_c + (w x x)_c = du_c + w_a x_b - w_b x_a,  w = H dth
      for (let k = 2; k < 5; k++) { const j = T[k][1] - 3; E.c[k] = -(H[3 * a + j] * x[b] - H[3 * b + j] * x[a]); }
    } else if (N.kind === 'avg') {
      let R = avg.get(N.node);
      if (!R) {
        const cur = (i) => { const x = sys.xOf(i), d = sys.off[i]; return [x[0] + u[d], x[1] + u[d + 1], x[2] + (sys.nd[i] > 2 ? u[d + 2] : 0)]; }, s = pilotState(sys, N.node, u), S = spread(cur, N.nodes, N.w), p = V.add(N.p, s.u), rows = averageRows(S, p, N.nodes, N.w), Hi = inv3(FE.spinMap(s.th));
        const M = rows.map((r) => new Map(r.map((q) => [q[0] * 6 + q[1], q[2]])));
        R = [M[0], M[1], M[2], ...[0, 1, 2].map((a) => { const o = new Map(); for (const k of M[3].keys()) o.set(k, Hi[3 * a] * M[3].get(k) + Hi[3 * a + 1] * M[4].get(k) + Hi[3 * a + 2] * M[5].get(k)); return o; })]; avg.set(N.node, R);
      }
      for (let k = 1; k < T.length; k++) { const v = R[N.c].get(T[k][0] * 6 + T[k][1]); if (v !== undefined) E.c[k] = -v; }
    } else if (N.kind === 'joint') { // numbers by small differences: few rows, few unknowns
      const h = 1e-6; for (let k = 0; k < T.length; k++) { const d = E.d[k], s = u[d]; u[d] = s + h; const f = jointValue(sys, N, u); u[d] = s - h; const g = jointValue(sys, N, u); u[d] = s; E.c[k] = (f - g) / (2 * h); }
    }
  }
  /* joint axes travel with the reference side */
  function jointValue(sys, N, u) {
    const A = pilotState(sys, N.A, u), B = pilotState(sys, N.B, u), Ra = FE.expRot(A.th);
    if (N.b === 0) return V.dot(TR.mv(Ra, N.a), V.sub(B.u, A.u));
    return V.dot(N.a, FE.logRot(mm3(tr3(Ra), FE.expRot(B.th))));
  }
  const inv3 = (m) => { const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C; return [A / D, (c * h - b * i) / D, (b * f - c * e) / D, B / D, (a * i - c * g) / D, (c * d - a * f) / D, C / D, (b * g - a * h) / D, (a * e - b * d) / D]; };
  /* left side of each equation at u; nonlinear links use their true shape */
  function eqValue(sys, E, u) {
    if (!E.nlf) { let s = 0; for (let i = 0; i < E.d.length; i++) s += E.c[i] * u[E.d[i]]; return s; }
    const N = E.nlf;
    if (N.kind === 'rigid') { const { u: up, th } = pilotState(sys, N.node, u), x = TR.mv(FE.expRot(th), N.r); return u[sys.off[N.i] + N.c] - up[N.c] - (x[N.c] - N.r[N.c]); }
    if (N.kind === 'joint') return jointValue(sys, N, u);
    return 0; // averages are followed step by step
  }

  /* ==================================================================== rigid motions nothing resists */
  function findFree(sys) {
    const nb = sys.partList.length, bodyOf = new Int32Array(sys.nx); let B = nb;
    for (let i = 0; i < sys.nx; i++) bodyOf[i] = sys.partIdxX[i] >= 0 ? sys.partIdxX[i] : sys.nd[i] >= 1 && i >= sys.nn ? B++ : -1;
    sys.free = []; sys.contactHeld = [];
    if (B > 400) return;
    const c = Array.from({ length: B }, () => [0, 0, 0]), cnt = new Float64Array(B), size = new Float64Array(B), X = sys.X;
    for (let i = 0; i < sys.nx; i++) { const b = bodyOf[i]; if (b >= 0) { cnt[b]++; for (let k = 0; k < 3; k++) c[b][k] += X[3 * i + k]; } }
    for (let b = 0; b < B; b++) c[b] = V.mul(c[b], 1 / (cnt[b] || 1));
    for (let i = 0; i < sys.nx; i++) { const b = bodyOf[i]; if (b >= 0) size[b] = Math.max(size[b], Math.hypot(X[3 * i] - c[b][0], X[3 * i + 1] - c[b][1], X[3 * i + 2] - c[b][2])); }
    let L = 0; for (let b = 0; b < nb; b++) L = Math.max(L, size[b]); L = L || 1;
    const rowOf = (d, v, out) => { // coefficient v on dof d as a function of the rigid motions
      const i = sys.dofNode[d], k = d - sys.off[i], b = bodyOf[i]; if (b < 0) return; if (sys.nd[i] === 1) return;
      const o = 6 * b, r = [(X[3 * i] - c[b][0]) / L, (X[3 * i + 1] - c[b][1]) / L, (X[3 * i + 2] - c[b][2]) / L], add = (j, w) => out.set(j, (out.get(j) || 0) + w);
      if (k < 3) { add(o + k, v); const p = (k + 1) % 3, q = (k + 2) % 3; add(o + 3 + p, v * r[q]); add(o + 3 + q, -v * r[p]); } else add(o + k, v / L); // rotation unknowns are scaled by L
    };
    const n = 6 * B, N = new Float64Array(n * n), hold = new Uint8Array(B);
    const addRow = (m, w) => { let s = 0; for (const v of m.values()) s += v * v; if (s < 1e-30) return; const f = (w || 1); for (const [i, a] of m) { hold[(i / 6) | 0] = 1; for (const [j, b] of m) N[i * n + j] += f * a * b; } };
    /* parts of one imported mesh may share nodes: such a node moves with both */
    for (const b of sys.blocks) for (const i of new Set(b.conn)) {
      const p = bodyOf[i]; if (p < 0 || p === b.pi) continue;
      for (let k = 0; k < (b.nd > 3 && sys.nd[i] > 3 ? 6 : 3) && k < sys.nd[i]; k++) { const m = new Map(); rowOf(sys.off[i] + k, 1, m); bodyOf[i] = b.pi; rowOf(sys.off[i] + k, -1, m); bodyOf[i] = p; addRow(m); }
    }
    for (const E of sys.eqs) { const m = new Map(); for (let i = 0; i < E.d.length; i++) rowOf(E.d[i], E.c[i], m); addRow(m); }
    for (const x of sys.extras) if (x.K) { // stiffness between bodies: use its own null space
      const m = x.dofs.length; let top = 0; for (let i = 0; i < m; i++) top = Math.max(top, x.K[i * m + i]); if (!top) continue;
      const R = Array.from(x.dofs, (d) => { const q = new Map(); if (d >= 0) rowOf(d, 1, q); return q; });
      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) { const k = x.K[i * m + j] / top; if (k) for (const [a, va] of R[i]) for (const [b, vb] of R[j]) N[a * n + b] += k * va * vb; }
    }
    const addPoints = (list) => { for (const C of list) if (C.ties) C.ties((dofs, co) => { const m = new Map(); for (let i = 0; i < dofs.length; i++) if (dofs[i] >= 0) rowOf(dofs[i], co[i], m); addRow(m); }); };
    addPoints(sys.linContacts);
    /* motions that make no sense: out-of-plane for flat parts, all of a helper node that is only a bolt's shortening */
    const flat = new Uint8Array(B), dead = new Uint8Array(B); for (let i = 0; i < sys.nx; i++) if (bodyOf[i] >= 0) { if (sys.nd[i] === 2) flat[bodyOf[i]] = 1; if (sys.nd[i] === 1) dead[bodyOf[i]] = 1; }
    const axi = new Uint8Array(B); for (const b of sys.blocks) if (b.o.flat === 'axi') axi[b.pi] = 1;
    for (let b = 0; b < B; b++) for (let k = 0; k < 6; k++) if (dead[b] || (flat[b] && (k === 2 || k === 3 || k === 4)) || (axi[b] && k !== 1)) N[(6 * b + k) * (n + 1)] += 1;
    const solve = () => {
      const parent = Array.from({ length: B }, (_, i) => i), find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; }, modes = [];
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) if (N[i * n + j]) parent[find((i / 6) | 0)] = find((j / 6) | 0);
      const groups = new Map(); for (let b = 0; b < B; b++) { const r = find(b); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(b); }
      for (const g of groups.values()) {
        if (!g.some((b) => b < nb)) continue; if (g.length > 60) continue;
        const m = 6 * g.length, S = new Float64Array(m * m); for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) S[i * m + j] = N[(6 * g[(i / 6) | 0] + (i % 6)) * n + 6 * g[(j / 6) | 0] + (j % 6)];
        const { w, v } = FE.eigSym(S, m); let top = 1e-3; for (const x of w) top = Math.max(top, x);
        const gm = []; for (let k = 0; k < m; k++) if (w[k] < 1e-10 * top) { const a = new Float64Array(m); for (let i = 0; i < m; i++) a[i] = v[i * m + k]; gm.push(a); }
        for (const a of tidy(gm, m)) { let who = -1, bv = 0; g.forEach((b, q) => { let s = 0; for (let k = 0; k < 6; k++) s += a[6 * q + k] ** 2; if (b < nb && s > bv) { bv = s; who = q; } }); if (who < 0) continue;
          const T = [a[6 * who], a[6 * who + 1], a[6 * who + 2]], Ro = [a[6 * who + 3], a[6 * who + 4], a[6 * who + 5]], turn = V.len(Ro) > 0.5 * V.len(T);
          modes.push({ part: sys.partList[g[who]], parts: g.filter((b, q) => b < nb && Math.max(...a.subarray(6 * q, 6 * q + 6).map(Math.abs)) > 1e-3).map((b) => sys.partList[b]), turn, dir: V.unit(turn ? Ro : T), amp: g.map((b, q) => [b, a.slice(6 * q, 6 * q + 6)]) }); }
      }
      return modes;
    };
    sys._rigid = { bodyOf, c, L };
    sys.free = solve();
    if (sys.free.length && sys.contacts.length + sys.ground.length) { const before = sys.free; addPoints(sys.contacts); addPoints(sys.ground.filter((g) => g.C).map((g) => g.C)); sys.freeWithContact = solve(); sys.contactHeld = before.filter((m) => !sys.freeWithContact.some((q) => q.part === m.part && q.turn === m.turn && Math.abs(V.dot(q.dir, m.dir)) > 0.99)); }
    else sys.freeWithContact = sys.free;
  }
  /* null vectors come out mixed; reduce them so each is one clean direction where possible */
  function tidy(gm, m) {
    const out = gm.map((a) => Float64Array.from(a)), used = new Set();
    for (let r = 0; r < out.length; r++) {
      let bi = -1, bj = r, bv = 0; for (let j = r; j < out.length; j++) for (let i = 0; i < m; i++) if (!used.has(i) && Math.abs(out[j][i]) > bv * 1.0001) { bv = Math.abs(out[j][i]); bi = i; bj = j; }
      if (bi < 0) break; used.add(bi); const t = out[r]; out[r] = out[bj]; out[bj] = t; const p = out[r][bi]; for (let i = 0; i < m; i++) out[r][i] /= p;
      for (let j = 0; j < out.length; j++) if (j !== r) { const f = out[j][bi]; if (f) for (let i = 0; i < m; i++) out[j][i] -= f * out[r][i]; }
    }
    return out;
  }
  FE.sayFree = function (sys, modes) {
    const seen = new Set(), out = [];
    for (const m of modes) { const p = partOf(sys.doc, m.part), k = m.part + m.turn + m.dir.map((v) => Math.abs(v).toFixed(2)); if (seen.has(k)) continue; seen.add(k);
      const a = m.dir.map(Math.abs), i = a.indexOf(Math.max(...a)), nice = a[i] > 0.99 ? 'XYZ'[i] : `(${m.dir.map((v) => v.toFixed(2)).join(', ')})`; out.push([p ? p.name : m.part, m.turn ? `turn about ${nice}` : `slide along ${nice}`]); }
    const by = new Map(); for (const [p, t] of out) { if (!by.has(p)) by.set(p, []); by.get(p).push(t); }
    return [...by].map(([p, t]) => `“${p}” can ${t.length >= 6 ? 'move freely' : t.join(', ')}`).join('; ');
  };
  /* full vector of one of those motions */
  FE.freeVector = function (sys, m) {
    const { bodyOf, c, L } = sys._rigid, v = new Float64Array(sys.nf), A = new Map(m.amp), X = sys.X;
    for (let i = 0; i < sys.nx; i++) { const a = A.get(bodyOf[i]); if (!a) continue; const b = bodyOf[i], w = [a[3] / L, a[4] / L, a[5] / L], r = [X[3 * i] - c[b][0], X[3 * i + 1] - c[b][1], X[3 * i + 2] - c[b][2]], q = V.cross(w, r), d = sys.off[i], k = sys.nd[i]; if (k >= 2) { v[d] = a[0] + q[0]; v[d + 1] = a[1] + q[1]; } if (k >= 3) v[d + 2] = a[2] + q[2]; if (k === 6) { v[d + 3] = w[0]; v[d + 4] = w[1]; v[d + 5] = w[2]; } }
    return v;
  };
  /* inertia relief: pin just enough dofs to stop the free motions; statics.js balances the load so those pins carry nothing */
  function relieve(sys) {
    const F = sys.free.map((m) => FE.freeVector(sys, m)), k = F.length, W = F.map((v) => Float64Array.from(v)); sys.relief = { modes: F, pins: [] };
    for (let r = 0; r < k; r++) {
      let bd = -1, bv = 0; for (let d = 0; d < sys.off[sys.nn]; d++) if (sys.slave[d] < 0 && d - sys.off[sys.dofNode[d]] < 3 && Math.abs(W[r][d]) > bv) { bv = Math.abs(W[r][d]); bd = d; }
      if (bd < 0) break; sys.relief.pins.push(bd); sys.eqs.push({ d: Int32Array.of(bd), c: Float64Array.of(1), val: null, owner: null, pref: bd, nlf: null, T: null });
      for (let j = r + 1; j < k; j++) { const f = W[j][bd] / W[r][bd]; if (f) for (let d = 0; d < sys.nf; d++) W[j][d] -= f * W[r][d]; }
    }
    eliminate(sys); sys.freed = sys.free; sys.free = []; sys.freeWithContact = [];
  }

  /* ==================================================================== assembly
     Element dofs that are slaves are replaced by their masters. Elements touching a long row (an average over a whole face)
     are first summed in one dense patch and transformed once. */
  class Assembler {
    constructor(sys, sets) {
      this.sys = sys; this.sets = sets; const eqOf = sys.eqOf, groups = [];
      this.sup = sets.map(() => null); const bySize = new Map(), dense = [], LONG = 90;
      const uf = new Map(), find = (i) => { while (uf.get(i) !== i) i = uf.get(i); return i; };
      for (let s = 0; s < sets.length; s++) {
        const { ne, m, dofs } = sets[s], eq = new Int32Array(ne * m); let sup = null;
        for (let e = 0; e < ne; e++) {
          let sl = false, long = null;
          for (let i = 0; i < m; i++) { const d = dofs[e * m + i], q = d < 0 ? -1 : eqOf[d]; eq[e * m + i] = q < -1 ? -1 : q; if (q < -1) { sl = true; const k = -2 - q; if (sys.rows[k].tq.length > LONG) (long = long || []).push(k); } }
          if (!sl) continue;
          for (let i = 0; i < m; i++) eq[e * m + i] = -1;
          if (!sup) sup = this.sup[s] = new Array(ne).fill(null);
          if (long) { for (const k of long) if (!uf.has(k)) uf.set(k, k); for (const k of long) uf.set(find(k), find(long[0])); sup[e] = { dense: long[0] }; dense.push([s, e]); continue; }
          const cols = new Map(), rd = [], ra = [];
          for (let i = 0; i < m; i++) { const d = dofs[e * m + i], q = d < 0 ? -1 : eqOf[d]; let c = NONE_I, a = NONE_F; if (q >= 0) { c = [q]; a = ONE; } else if (q < -1) { const R = sys.rows[-2 - q]; c = R.tq; a = R.ta; } const loc = new Int32Array(c.length); for (let j = 0; j < c.length; j++) { let k = cols.get(c[j]); if (k === undefined) cols.set(c[j], (k = cols.size)); loc[j] = k; } rd.push(loc); ra.push(a); }
          const S = { mr: cols.size, cols: Int32Array.from(cols.keys()), rd, ra, m }; sup[e] = S;
          if (S.mr) { if (!bySize.has(S.mr)) bySize.set(S.mr, []); bySize.get(S.mr).push(S); }
        }
        groups.push({ ne, m, eq });
      }
      for (const [mr, list] of bySize) { const eq = new Int32Array(list.length * mr), g = groups.length; list.forEach((S, k) => { eq.set(S.cols, k * mr); S.g = g; S.k = k; }); groups.push({ ne: list.length, m: mr, eq }); }
      this.patches = [];
      if (dense.length) {
        const by = new Map();
        for (const [s, e] of dense) { const r = find(this.sup[s][e].dense); let P = by.get(r); if (!P) { by.set(r, (P = { dofs: new Map() })); this.patches.push(P); } const { m, dofs } = sets[s], loc = new Int32Array(m); for (let i = 0; i < m; i++) { const d = dofs[e * m + i]; if (d < 0) { loc[i] = -1; continue; } let k = P.dofs.get(d); if (k === undefined) P.dofs.set(d, (k = P.dofs.size)); loc[i] = k; } this.sup[s][e] = { patch: P, loc, m }; }
        for (const P of this.patches) { const cols = new Map(); P.nd = P.dofs.size; P.rd = []; P.ra = []; for (const d of P.dofs.keys()) { const q = eqOf[d]; let c = NONE_I, a = NONE_F; if (q >= 0) { c = [q]; a = ONE; } else if (q < -1) { const R = sys.rows[-2 - q]; c = R.tq; a = R.ta; } P.rd.push(Int32Array.from(c, (x) => { let k = cols.get(x); if (k === undefined) cols.set(x, (k = cols.size)); return k; })); P.ra.push(a); } P.mr = cols.size; P.K = null; P.g = groups.length; groups.push({ ne: 1, m: P.mr, eq: Int32Array.from(cols.keys()) }); }
      }
      this.P = TR.la.pattern(sys.n, groups); this.W = new Float64Array(0); this.Kr = new Float64Array(0);
    }
    matrix() { return TR.la.matrix(this.P); }
    add(A, s, e, Ke, scale) {
      const S = this.sup[s] && this.sup[s][e], f = scale === undefined ? 1 : scale;
      if (!S) return void A.addElem(s, e, Ke, f);
      if (S.patch) { const P = S.patch, m = S.m, n = P.nd; if (!P.K) P.K = new Float64Array(n * n); for (let i = 0; i < m; i++) { const a = S.loc[i]; if (a >= 0) for (let j = 0; j < m; j++) { const b = S.loc[j]; if (b >= 0) P.K[a * n + b] += f * Ke[i * m + j]; } } return; }
      if (S.mr) A.addElem(S.g, S.k, this.fold(Ke, S.m, S.mr, S.rd, S.ra), f);
    }
    fold(K, m, mr, rd, ra) {
      if (this.W.length < m * mr) this.W = new Float64Array(m * mr); if (this.Kr.length < mr * mr) this.Kr = new Float64Array(mr * mr);
      const W = this.W, R = this.Kr; W.fill(0, 0, m * mr); R.fill(0, 0, mr * mr);
      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) { const k = K[i * m + j]; if (k) { const c = rd[j], a = ra[j]; for (let q = 0; q < c.length; q++) W[i * mr + c[q]] += k * a[q]; } }
      for (let i = 0; i < m; i++) { const c = rd[i], a = ra[i]; for (let q = 0; q < c.length; q++) { const f = a[q], o = c[q] * mr, w = i * mr; if (f) for (let j = 0; j < mr; j++) R[o + j] += f * W[w + j]; } }
      return R;
    }
    /* call once after the last add */
    flush(A) { for (const P of this.patches) if (P.K) { A.addElem(P.g, 0, this.fold(P.K, P.nd, P.mr, P.rd, P.ra), 1); P.K = null; } return A; }
  }
  const ONE = Float64Array.of(1);
  FE.Assembler = Assembler;

  /* loaded facets as element sets, for pressure that turns with the surface */
  function pressSets(sys, q) {
    const out = [], add = (type, n, conn, ne, side) => { const dofs = new Int32Array(ne * n * 3); for (let i = 0; i < ne * n; i++) for (let k = 0; k < 3; k++) dofs[3 * i + k] = k < sys.nd[conn[i]] ? sys.off[conn[i]] + k : -1; out.push({ ne, m: 3 * n, dofs, press: q, type, conn, n, edge: side }); };
    for (const g of q.press.facets) add(g.type, NF[g.type], g.conn, g.n, null);
    for (const E of q.press.edges) add(E.l.npl === 3 ? 'line3' : 'line2', E.l.npl, E.l.conn, E.l.n, E);
    return out;
  }

  /* ==================================================================== whole blocks at once
     The desktop engine makes and adds the matrices of linear solids and shells on all cores (desktop/native/src/elem.cpp). Everything else, and every browser, goes
     through the loops over elements below. */
  const STIFF = 0, MASS = 1, LUMPED = 2, crew = () => (TR.la.backend === 'native' && TR.native && TR.native.elemAdd ? TR.native : null);
  /* the tables for a block, or null when it has to go one element at a time */
  const packed = (b, T, what) => { if (b.ne < 32 || !crew() || !TR.el.pack) return null; const o = b.o, t = o.T; o.T = b.Tref; const E = TR.el.pack(b.type, b.mat, o, !!T, what || 'K'); o.T = t; return E; };
  const packedNL = (b, T, large) => { if (b.ne < 32 || !crew() || !TR.native.elemNl || b.nd !== 3) return null; const o = b.o, t = [o.T, o.Tref, o.large]; o.T = o.Tref = b.Tref; o.large = large; const E = TR.el.packNL(b.type, b.mat, o, !!T); o.T = t[0]; o.Tref = t[1]; o.large = t[2]; return E; };
  /* an element is folded: the ordinary code says so in its own words */
  const folded = (sys, b, e) => { TR.el.K(b.type, gather(sys.X, b, e, new Float64Array(3 * b.npe)), b.mat, sys.elemO(b, e, null), new Float64Array(b.m * b.m)); TR.fail('Part of the mesh is folded: an element is turned inside out.'); };
  FE.packed = packed; FE.packedNL = packedNL; FE.folded = folded; FE.crew = crew;

  /* ==================================================================== methods */
  const proto = {
    /* adds f * the matrices of block b (set k) to A. false = not possible here. one(e) makes the matrix of element e, for the few with constrained nodes */
    addBlock(A, k, b, kind, T, scale, f, one) {
      const E = packed(b, T, kind === STIFF ? 'K' : 'M'), asm = this.asm; if (!E) return false;
      const w = scale ? Float64Array.from(scale.subarray ? scale.subarray(b.e0, b.e0 + b.ne) : scale.slice(b.e0, b.e0 + b.ne)) : null, bad = TR.native.elemAdd(E, kind, this.X, b.conn, A.P.blocks[k].eq, A.P.ptr, A.P.idx, A.a, w, f); if (bad >= 0) folded(this, b, bad);
      const sup = asm.sup && asm.sup[k]; if (sup) for (let e = 0; e < b.ne; e++) if (sup[e]) asm.add(A, k, e, one(e), w ? f * w[e] : f);
      return true;
    },
    eq(node, dof) { return dof < this.nd[node] ? this.eqOf[this.off[node] + dof] : -1; },
    /* element sets in assembly order: blocks, extras grouped by size, linear contact */
    baseSets() {
      if (this._sets) return this._sets;
      const sets = this.blocks.map((b) => ({ ne: b.ne, m: b.m, dofs: b.dofs, block: b })), by = new Map();
      for (const x of this.extras) { const m = x.dofs.length; if (!by.has(m)) by.set(m, []); by.get(m).push(x); }
      for (const [m, list] of by) { const dofs = new Int32Array(list.length * m); list.forEach((x, k) => dofs.set(x.dofs, k * m)); sets.push({ ne: list.length, m, dofs, extras: list }); }
      if (this.large) for (const q of this.terms) if (q.press) sets.push(...pressSets(this, q));
      for (const C of this.linContacts) for (const g of C.sets) sets.push({ ne: g.ne, m: g.m, dofs: g.dofs, contact: g, C });
      for (const C of this.contacts) for (const g of C.sets) sets.push({ ne: g.ne, m: g.m, dofs: g.dofs, live: g, C }); // filled by the nonlinear solver
      return (this._sets = sets);
    },
    /* call when contact pairs changed: the matrix pattern has to grow */
    newPattern() { this._sets = null; this.asm = null; this.P = null; },
    assembler() { if (!this.asm) { this.asm = new Assembler(this, this.baseSets()); this.P = this.asm.P; } return this.asm; },
    elemO(b, e, T) { const o = b.o; if (T) { let s = 0; for (let i = 0; i < b.npe; i++) { const q = b.conn[e * b.npe + i]; s += q < this.nn ? T[q] : b.Tref; } o.T = s / b.npe; } else o.T = b.Tref; return o; },
    matTemp(t) { if (!this.hasTemp) return null; const end = t == null ? TR.fe.endTime(this.analysis) : t; return this.temp(end, 1); },
    Kmat(opts) {
      opts = opts || {}; const asm = this.assembler(), A = asm.matrix(), T = this.matTemp(opts.t), X = this.X; this._tK = opts.t;
      asm.sets.forEach((s, k) => {
        if (s.block) { const b = s.block; if (b.rigid || (opts.skip && opts.skip(b))) return; const xe = new Float64Array(3 * b.npe), Ke = new Float64Array(b.m * b.m), one = (e) => { gather(X, b, e, xe); TR.el.K(b.type, xe, b.mat, this.elemO(b, e, T), Ke); return Ke; }; if (this.addBlock(A, k, b, STIFF, T, opts.scale, 1, one)) return; for (let e = 0; e < b.ne; e++) asm.add(A, k, e, one(e), opts.scale ? opts.scale[b.e0 + e] : 1); }
        else if (s.extras) s.extras.forEach((x, e) => { if (x.K && !(opts.nl && x.nl)) asm.add(A, k, e, x.K, 1); });
        else if (s.contact && !opts.noContact) { const Ke = new Float64Array(s.m * s.m); for (let e = 0; e < s.ne; e++) asm.add(A, k, e, s.C.linKe(s.contact, e, Ke), 1); }
      });
      asm.flush(A);
      if (this.weakK && !opts.noWeak) this.addWeak(A, this.weakK);
      return A;
    },
    /* tiny springs to ground on every free translation */
    addWeak(A, f) { const n = this.n, d = this.diag(A); let s = 0, c = 0; for (let i = 0; i < n; i++) if (d[i] > 0) { s += d[i]; c++; } const k = (f * s) / Math.max(1, c); this.weakVal = k; for (let q = 0; q < this.off[this.nn]; q++) { const e = this.eqOf[q]; if (e >= 0 && q - this.off[this.dofNode[q]] < 3) A.addDiag(e, k); } return k; },
    diag(A) { const P = A.P || this.P, d = new Float64Array(this.n); for (let i = 0; i < this.n; i++) for (let p = P.ptr[i]; p < P.ptr[i + 1]; p++) if (P.idx[p] === i) { d[i] = A.a[p]; break; } return d; },
    Mmat(opts) {
      opts = opts || {}; const asm = this.assembler(), A = asm.matrix(), X = this.X;
      asm.sets.forEach((s, k) => {
        if (s.block) { const b = s.block, xe = new Float64Array(3 * b.npe), Me = new Float64Array(b.m * b.m), one = (e) => { gather(X, b, e, xe); TR.el.M(b.type, xe, b.mat, this.elemO(b, e, null), Me, !!opts.lumped); return Me; }; if (this.addBlock(A, k, b, opts.lumped ? LUMPED : MASS, null, opts.scale, 1, one)) return; for (let e = 0; e < b.ne; e++) asm.add(A, k, e, one(e), opts.scale ? opts.scale[b.e0 + e] : 1); }
        else if (s.extras) s.extras.forEach((x, e) => { if (x.M) asm.add(A, k, e, x.M, 1); });
      });
      return asm.flush(A);
    },
    /* dashpots, plus material damping ratios turned into stiffness damping at the given circular frequency */
    Cmat(opts) {
      const w = opts && opts.omega, dash = this.extras.some((x) => x.C), md = w > 0 && this.blocks.some((b) => b.mat.zetaM > 0); if (!dash && !md) return null;
      const asm = this.assembler(), A = asm.matrix(), X = this.X, T = this.matTemp();
      asm.sets.forEach((s, k) => {
        if (s.block && md && s.block.mat.zetaM > 0 && !s.block.rigid) { const b = s.block, xe = new Float64Array(3 * b.npe), Ke = new Float64Array(b.m * b.m), one = (e) => { gather(X, b, e, xe); TR.el.K(b.type, xe, b.mat, this.elemO(b, e, T), Ke); return Ke; }; if (this.addBlock(A, k, b, STIFF, T, null, (2 * b.mat.zetaM) / w, one)) return; for (let e = 0; e < b.ne; e++) asm.add(A, k, e, one(e), (2 * b.mat.zetaM) / w); }
        else if (s.extras) s.extras.forEach((x, e) => { if (x.C) asm.add(A, k, e, x.C, 1); });
      });
      return asm.flush(A);
    },
    /* stress stiffness from the linear stress of a displacement (full vector, or reduced with no prescribed motion) */
    Gmat(uIn, opts) {
      const u = uIn.length === this.nf ? uIn : this.expand(uIn, TR.fe.endTime(this.analysis)), asm = this.assembler(), A = asm.matrix(), X = this.X, T = this.matTemp(opts && opts.t);
      asm.sets.forEach((s, k) => {
        if (!s.block || s.block.rigid) return; const b = s.block, xe = new Float64Array(3 * b.npe), ue = new Float64Array(b.m), Ke = new Float64Array(b.m * b.m), Te = new Float64Array(b.npe);
        for (let e = 0; e < b.ne; e++) { gather(X, b, e, xe); for (let i = 0; i < b.m; i++) ue[i] = u[b.dofs[e * b.m + i]]; const o = this.elemO(b, e, T); if (T) { for (let i = 0; i < b.npe; i++) { const q = b.conn[e * b.npe + i]; Te[i] = q < this.nn ? T[q] : b.Tref; } o.Te = Te; o.Tref = b.Tref; } TR.el.geo(b.type, xe, ue, b.mat, o, Ke); o.Te = undefined; asm.add(A, k, e, Ke, 1); }
      });
      return asm.flush(A);
    },
    /* full products, element by element. only: skip elements where v is zero */
    mul(kind, v, opts) {
      const out = new Float64Array(this.nf), X = this.X, T = kind === 'K' ? this.matTemp(this._tK) : null; opts = opts || {};
      for (const b of this.blocks) {
        if ((kind === 'K' && b.rigid) || kind === 'C' || (opts.skip && opts.skip(b))) continue; const E = packed(b, T, kind); if (E) { const bad = TR.native.elemMul(E, kind === 'K' ? STIFF : MASS, X, b.conn, b.dofs, v, out); if (bad >= 0) folded(this, b, bad); continue; } const m = b.m, xe = new Float64Array(3 * b.npe), Ke = new Float64Array(m * m), ve = new Float64Array(m);
        for (let e = 0; e < b.ne; e++) { let any = false; for (let i = 0; i < m; i++) if ((ve[i] = v[b.dofs[e * m + i]])) any = true; if (!any) continue; gather(X, b, e, xe); if (kind === 'K') TR.el.K(b.type, xe, b.mat, this.elemO(b, e, T), Ke); else TR.el.M(b.type, xe, b.mat, this.elemO(b, e, null), Ke, false); for (let i = 0; i < m; i++) { let s = 0; for (let j = 0; j < m; j++) s += Ke[i * m + j] * ve[j]; out[b.dofs[e * m + i]] += s; } }
      }
      const dense = (K, d, m) => { for (let i = 0; i < m; i++) if (d[i] >= 0) { let s = 0; for (let j = 0; j < m; j++) if (d[j] >= 0) s += K[i * m + j] * v[d[j]]; out[d[i]] += s; } };
      for (const x of this.extras) { if (kind === 'K' && opts.nl && x.nl) continue; if (x[kind]) dense(x[kind], x.dofs, x.dofs.length); }
      if (kind === 'K' && !opts.noContact) for (const C of this.linContacts) for (const g of C.sets) { const Ke = new Float64Array(g.m * g.m); for (let e = 0; e < g.ne; e++) dense(C.linKe(g, e, Ke), g.dofs.subarray(e * g.m, (e + 1) * g.m), g.m); }
      return out;
    },
    Kmul(v, o) { return this.mul('K', v, o); }, Mmul(v) { return this.mul('M', v); }, Cmul(v) { return this.mul('C', v); },

    /* ---- loads ---- */
    bodyLoad(l, comps, spec) {
      const S = spec || { only: null, n: 3, b: (x, k, b) => { b[0] = k === 0 ? 1 : 0; b[1] = k === 1 ? 1 : 0; b[2] = k === 2 ? 1 : 0; } }, sys = this;
      const lay = (k, out, u) => {
        const b3 = [0, 0, 0];
        for (const b of sys.blocks) { if (S.only && !S.only.has(b.part.id)) continue; const rho = +b.mat.rho || 0; if (!rho) continue; const xe = new Float64Array(3 * b.npe), be = new Float64Array(3 * b.npe), fe = new Float64Array(b.m);
          for (let e = 0; e < b.ne; e++) { gather(sys.X, b, e, xe); for (let i = 0; i < b.npe; i++) { const x = [xe[3 * i], xe[3 * i + 1], xe[3 * i + 2]]; if (u) for (let c = 0; c < Math.min(3, b.nd); c++) x[c] += u[b.dofs[e * b.m + i * b.nd + c]]; S.b(x, k, b3); be[3 * i] = rho * b3[0]; be[3 * i + 1] = rho * b3[1]; be[3 * i + 2] = rho * b3[2]; } fe.fill(0); TR.el.body(b.type, xe, be, b.o, fe); for (let i = 0; i < b.m; i++) out[b.dofs[e * b.m + i]] += fe[i]; } }
        if (!S.only) for (const x of sys.extras) { if (x.tag === 'mass') { S.b(sys.xOf(x.node), k, b3); put(sys, out, x.node, x.m * b3[0], x.m * b3[1], x.m * b3[2]); } else if (x.tag === 'beam') for (const q of [0, 1]) { const i = x.at[6 * q][0]; S.b(sys.xOf(i), k, b3); put(sys, out, i, (x.mass * b3[0]) / 2, (x.mass * b3[1]) / 2, (x.mass * b3[2]) / 2); } }
      };
      if (S.moves && this.large) general(this, l, (out, t, r, f, s, u) => { const c = comps(t, f, r)[0] * s; if (!c) return; const q = new Float64Array(sys.nf); lay(0, q, u); for (let i = 0; i < q.length; i++) out[i] += c * q[i]; }, { follow: true });
      else separable(this, l, (t, f, r) => comps(t, f, r).slice(0, S.n || 3), (k, out) => lay(k, out));
    },
    addThermal(out, t, ramp, scale, skip) {
      if (!this.hasTemp) return; const T = this.temp(t, ramp), X = this.X;
      for (const b of this.blocks) { if (b.rigid || (skip && skip(b))) continue; const xe = new Float64Array(3 * b.npe), Te = new Float64Array(b.npe), fe = new Float64Array(b.m); for (let e = 0; e < b.ne; e++) { let any = false; for (let i = 0; i < b.npe; i++) { const q = b.conn[e * b.npe + i]; Te[i] = q < this.nn ? T[q] : T[this.twinOf(q)]; if (Math.abs(Te[i] - b.Tref) > 1e-12) any = true; } if (!any) continue; gather(X, b, e, xe); fe.fill(0); TR.el.thermal(b.type, xe, b.mat, Te, b.Tref, this.elemO(b, e, T), fe); for (let i = 0; i < b.m; i++) out[b.dofs[e * b.m + i]] += scale * fe[i]; } }
    },
    /* the mesh node a doubled bolt node was copied from */
    twinOf(q) { if (!this._twin) { this._twin = new Map(); for (const E of this.eqs) if (E.d.length >= 2 && this.dofNode[E.d[0]] >= this.nn && this.nd[this.dofNode[E.d[0]]] === 3) this._twin.set(this.dofNode[E.d[0]], this.dofNode[E.d[1]]); } return this._twin.get(q) ?? 0; },
    /* applied forces on all dofs. o: {freq, only: load id, ramp, u (current displacement, for loads that follow), mech: leave thermal out, nl: leave out what the nonlinear solver follows itself,
       follow: true/false = only / everything but loads that depend on u, skipThermal(block)} */
    loadFull(t, o) {
      o = o || {}; const out = o.out || new Float64Array(this.nf), r = o.ramp == null ? 1 : o.ramp;
      for (const q of this.terms) { if ((o.only && q.id !== o.only) || (o.nl && (q.nl || q.press)) || (o.follow === false && q.follow) || (o.follow && !q.follow)) continue; q.add(out, t, r, o.freq, 1, o.u); }
      if (!o.mech && !o.follow && (!o.only || this.terms.every((q) => q.id !== o.only))) this.addThermal(out, t, r, 1, o.skipThermal);
      return out;
    },
    load(t, o) {
      const f = this.loadFull(t, o); if (o && o.only) return this.reduce(f);
      const g = this.g(t, o); if (g.any) { const k = this.Kmul(g); for (let i = 0; i < f.length; i++) f[i] -= k[i]; }
      return this.reduce(f);
    },
    loadC(freq, o) {
      const re = new Float64Array(this.nf), im = new Float64Array(this.nf);
      for (const q of this.terms) { if (o && o.only && q.id !== o.only) continue; const c = Math.cos(q.phase), s = Math.sin(q.phase); if (Math.abs(c) > 1e-14) q.add(re, 0, 1, freq, c); if (Math.abs(s) > 1e-14) q.add(im, 0, 1, freq, s); }
      return [this.reduce(re), this.reduce(im)];
    },

    /* ---- constraints ---- */
    /* right sides b(t) of all equations */
    rhs(t, ramp, freq) { const b = new Float64Array(this.eqs.length); for (let i = 0; i < b.length; i++) { const E = this.eqs[i]; if (E.val) b[i] = E.val(t, ramp == null ? 1 : ramp, freq); } return b; },
    /* the part of u fixed by right sides b: u = T q + G b */
    fromRhs(b) {
      const g = new Float64Array(this.nf), R = this.rows, h = new Float64Array(R.length); let any = false;
      for (let k = 0; k < R.length; k++) { const r = R[k]; let v = b[r.eq]; if (r.L) for (const [j, f] of r.L) v -= f * h[j]; if (v) any = true; h[k] = r.h = v / r.piv; }
      if (any) for (let k = R.length - 1; k >= 0; k--) { const r = R[k]; let v = r.h; for (let i = 0; i < r.d.length; i++) if (this.slave[r.d[i]] >= 0) v += r.a[i] * g[r.d[i]]; g[r.s] = v; }
      g.any = any; return g;
    },
    g(t, o) { const b = this.rhs(t, o && o.ramp, o && o.freq), g = this.fromRhs(b); if (!this._checked && (g.any || b.some((v) => v))) { this._checked = true; this.checkConflicts(b); } return g; },
    checkConflicts(b) { let top = 0, bad = 0; for (const v of b) top = Math.max(top, Math.abs(v)); const who = new Set(); for (const q of this.redundant) { let v = b[q.eq]; if (q.L) for (const [j, f] of q.L) v -= f * this.rows[j].h; if (Math.abs(v) > 1e-6 * top) { bad++; const l = this.ownerName(this.eqs[q.eq].owner); if (l) who.add(l); } } if (bad) this.warn(`Supports disagree at ${bad} place${bad > 1 ? 's' : ''}: ${[...who].join(', ') || 'two supports'} ask${who.size === 1 ? 's' : ''} for a different movement than another support there. The first one was used.`); },
    ownerName(id) { const l = (this.analysis.loads || []).find((q) => q.id === id) || (this.doc.connections || []).find((q) => q.id === id); return l ? `“${l.name}”` : null; },
    expand(q, t, o) { const u = o === 0 ? new Float64Array(this.nf) : t == null ? new Float64Array(this.nf) : this.g(t, o); return this.addT(q, u); },
    /* u += T q */
    addT(q, u, s) { const e = this.eqOf, f = s === undefined ? 1 : s; for (let d = 0; d < e.length; d++) { const k = e[d]; if (k >= 0) u[d] += f * q[k]; else if (k < -1) { const R = this.rows[-2 - k], c = R.tq, a = R.ta; let v = 0; for (let i = 0; i < c.length; i++) v += a[i] * q[c[i]]; u[d] += f * v; } } return u; },
    reduce(f) { const e = this.eqOf, r = new Float64Array(this.n); for (let d = 0; d < e.length; d++) { const k = e[d], v = f[d]; if (!v) continue; if (k >= 0) r[k] += v; else if (k < -1) { const R = this.rows[-2 - k], c = R.tq, a = R.ta; for (let i = 0; i < c.length; i++) r[c[i]] += a[i] * v; } } return r; },
    /* free part of a full vector */
    pickFree(u) { const q = new Float64Array(this.n), e = this.eqOf; for (let d = 0; d < e.length; d++) if (e[d] >= 0) q[e[d]] = u[d]; return q; },
    relinearize(u) { return relinearize(this, u); },
    eqResidual(b, u) { const h = new Float64Array(this.eqs.length); for (let i = 0; i < h.length; i++) h[i] = b[i] - eqValue(this, this.eqs[i], u); return h; },
    get hasNL() { return this.eqs.some((E) => E.nlf); },

    split(f) {
      const u = new Float64Array(3 * this.nn), six = this.blocks.some((b) => b.nd === 6), rot = six ? new Float64Array(3 * this.nn) : null;
      for (let i = 0; i < this.nn; i++) { const d = this.off[i], k = this.nd[i]; if (!k) continue; u[3 * i] = f[d]; u[3 * i + 1] = f[d + 1]; if (k > 2) u[3 * i + 2] = f[d + 2]; if (k === 6) { rot[3 * i] = f[d + 3]; rot[3 * i + 1] = f[d + 4]; rot[3 * i + 2] = f[d + 5]; } }
      return { u, rot };
    },
    /* back from {u, rot} of a stored result set; helper nodes follow from the constraints */
    join(s) { const f = new Float64Array(this.nf); for (let i = 0; i < this.nn; i++) { const d = this.off[i], k = this.nd[i]; if (!k) continue; f[d] = s.u[3 * i]; f[d + 1] = s.u[3 * i + 1]; if (k > 2) f[d + 2] = s.u[3 * i + 2]; if (k === 6 && s.rot) { f[d + 3] = s.rot[3 * i]; f[d + 4] = s.rot[3 * i + 1]; f[d + 5] = s.rot[3 * i + 2]; } } for (let k = 0; k < this.rows.length; k++) { const R = this.rows[k]; if (this.dofNode[R.s] >= this.nn) { let v = 0; for (let i = 0; i < R.td.length; i++) v += R.ta[i] * f[R.td[i]]; f[R.s] = v; } } return f; },
    influence(dir) { const d = V.unit(dir), v = new Float64Array(this.nf); for (let i = 0; i < this.nx; i++) { const o = this.off[i], k = this.nd[i]; if (k < 2) continue; v[o] = d[0]; v[o + 1] = d[1]; if (k > 2) v[o + 2] = d[2]; } return v; },

    /* constraint forces from the leftover force r = internal - applied: r = C' lambda, solved along the elimination order */
    multipliers(r) {
      const R = this.rows, lam = new Float64Array(this.eqs.length), rr = Float64Array.from(r), l1 = new Float64Array(R.length);
      for (let k = 0; k < R.length; k++) { const q = R[k], v = rr[q.s]; l1[k] = v; if (v) for (let i = 0; i < q.d.length; i++) rr[q.d[i]] += q.a[i] * v; } // subtract this row's share from later slaves
      for (let k = R.length - 1; k >= 0; k--) { const q = R[k]; const v = l1[k] / q.piv; lam[q.eq] = v; if (q.L && v) for (const [j, f] of q.L) l1[j] -= f * v; }
      return lam;
    },
    /* force and moment a support puts on the structure */
    reaction(id, resid, u) {
      const O = this.owners[id]; if (!O) return { F: [0, 0, 0], M: [0, 0, 0], c: [0, 0, 0] };
      if (!O.c) O.c = O.l && O.l.scope ? FE.scopeCentre(this, O.l.scope) : [0, 0, 0];
      const F = [0, 0, 0], M = [0, 0, 0], c = O.c, add = (i, k, v) => { if (k < 3) { const x = this.xOf(i), f = [0, 0, 0]; f[k] = v; F[k] += v; const m = V.cross(V.sub(x, c), f); M[0] += m[0]; M[1] += m[1]; M[2] += m[2]; } else M[k - 3] += v; };
      if (O.bolt) { const B = O.bolt; return this.boltForce(B, resid); }
      if (resid) { if (this._lamOf !== resid) { this._lam = this.multipliers(resid); this._lamOf = resid; } this.eqs.forEach((E, q) => { if (E.owner !== id) return; const l = this._lam[q]; if (l) for (let i = 0; i < E.d.length; i++) { const n = this.dofNode[E.d[i]]; if (O.joint && n !== O.B) continue; add(n, E.d[i] - this.off[n], l * E.c[i]); } }); }
      if (O.elastic && u) for (const x of this.extras) if (x.owner === id) { const m = x.dofs.length; for (let i = 0; i < m; i++) if (x.dofs[i] >= 0) { let s = 0; for (let j = 0; j < m; j++) if (x.dofs[j] >= 0) s += x.K[i * m + j] * u[x.dofs[j]]; add(x.at[i][0], x.at[i][1], -s); } }
      if (O.ground && O.C && u) { const q = O.C.total(u); for (let k = 0; k < 3; k++) { F[k] += q.F[k]; M[k] += q.M[k]; } const m = V.cross(V.sub([0, 0, 0], c), q.F); for (let k = 0; k < 3; k++) M[k] += m[k]; }
      if (O.spring && u) { const s = this.springForce(O.spring, u); return { F: V.mul(s.e, -s.F), M: [0, 0, 0], c, N: s.F }; }
      return { F, M, c };
    },
    /* tension in the cut shank */
    boltForce(B, resid) { const lam = this._lamOf === resid ? this._lam : (this._lam = this.multipliers(resid)); this._lamOf = resid; let N = 0; const d = this.off[B.node]; this.eqs.forEach((E, q) => { if (E.d.length === 1) return; for (let i = 0; i < E.d.length; i++) if (E.d[i] === d) N += -lam[q] * E.c[i]; }); return { F: V.mul(B.axis, -N), M: [0, 0, 0], c: this.xOf(B.node), N: -N === 0 ? 0 : N }; },
    /* current axial force (+ tension) and direction of a spring */
    springForce(S, u, ramp) {
      const at = (i) => { const d = this.off[i], x = this.xOf(i); return [x[0] + u[d], x[1] + u[d + 1], x[2] + (this.nd[i] > 2 ? u[d + 2] : 0)]; };
      let e = S.e, dl; if (this.large) { const v = V.sub(at(S.B), S.A < 0 ? S.pa : at(S.A)), L = V.len(v); e = V.mul(v, 1 / (L || 1)); dl = L - S.L; S.Lc = L; }
      else { const ub = V.sub(at(S.B), this.xOf(S.B)), ua = S.A < 0 ? [0, 0, 0] : V.sub(at(S.A), this.xOf(S.A)); dl = V.dot(V.sub(ub, ua), e); S.Lc = S.L; }
      let F = S.k * dl + S.F0 * (ramp == null ? 1 : ramp), k = S.k;
      if (S.kind === 'tension' && F < 0) F = k = 0; else if (S.kind === 'compression' && F > 0) F = k = 0; return { F, k, e, dl };
    },
    /* fix the shortening of preloaded bolts where it is now, or set them free again */
    lockBolts(u) {
      let any = false;
      for (const B of this.bolts) { if (!B.l.lock || B.adj != null || B.locked != null) continue; B.locked = u[this.off[B.node]]; const v = B.locked; this.eqs.push({ d: Int32Array.of(this.off[B.node]), c: Float64Array.of(1), val: () => v, owner: null, pref: this.off[B.node], nlf: null, T: null }); any = true; }
      if (any) { eliminate(this); numberFree(this); } return any;
    }
  };

  /* ==================================================================== time */
  FE.endTimes = function (a) { const s = a.set || {}, n = Math.max(1, s.steps | 0 || 1), out = []; for (let i = 0; i < n; i++) { const e = s.endTimes && s.endTimes[i] && +(Array.isArray(s.endTimes[i]) ? s.endTimes[i][0] : s.endTimes[i]); out.push(e > (out[i - 1] || 0) ? e : (out[i - 1] || 0) + 1); } return out; };
  FE.endTime = function (a) { if (a.type === 'static' || a.type === 'topo') { const e = FE.endTimes(a); return e[e.length - 1]; } return a.set && a.set.tEnd ? a.set.tEnd : 1; };

  /* ==================================================================== setup check and dispatch */
  FE.check = function (doc, geom, mesh, a) {
    const errors = [], warnings = [], parts = doc.parts.filter((p) => !p.suppressed), def = TR.schema.analysis[a.type], loads = live(a.loads);
    const e = (text, hint) => errors.push({ text, hint });
    if (!parts.length) e('There are no parts to analyze.', 'Add a shape or open a file first.');
    for (const p of parts) if (!doc.materials.some((m) => m.id === p.mat)) e(`“${p.name}” has no material.`, 'Pick one in the part’s settings.');
    const meshed = new Set((mesh.blocks || []).map((b) => b.part)); for (const p of parts) if (!meshed.has(p.id)) e(`“${p.name}” has no mesh.`, 'Make the mesh again, or leave the part out.');
    for (const p of parts) if ((mesh.blocks || []).some((b) => b.part === p.id && TR.ET[b.type].dim === 2 && !['pstrain', 'axi'].includes(b.flat || p.flat)) && !(+p.thick > 0)) e(`“${p.name}” has no thickness.`, 'Type one in the part’s settings.');
    if (def && def.phys === 'struct' && a.type !== 'explicit' && a.type !== 'topo') { const t = (mesh.blocks || []).filter((b) => (b.type === 'tet4' || b.type === 'tri3') && meshed.has(b.part)).reduce((n, b) => n + b.ne, 0); if (t) warnings.push('This mesh uses straight-sided triangles or tetrahedra, which are too stiff and read stress low, often by 20% or more. Set the element order to quadratic unless you need them.'); }
    /* picks that point at faces, edges or corners the model no longer has */
    const has = (kind, p, i) => { const k = p + ':' + i; return kind === 'face' ? !!(mesh.facets && mesh.facets[k]) : kind === 'edge' ? !!(mesh.lines && mesh.lines[k]) : kind === 'vertex' ? !!(mesh.points && mesh.points[k] != null) : meshed.has(p); };
    const lost = (o, keys) => { let gone = 0, left = 0; for (const key of keys) { const s = FE.plain(doc, o[key]); if (!s || !s.items || !['face', 'edge', 'vertex', 'body'].includes(s.kind)) continue; for (const [p, i] of s.items) { const q = partOf(doc, p); if (q && q.suppressed) continue; if (q && has(s.kind, p, i)) left++; else gone++; } } return { gone, left }; };
    const report = (o, keys) => { const { gone, left } = lost(o, keys); if (!gone) return; if (left) warnings.push(`“${o.name}” was set on ${gone} place${gone > 1 ? 's' : ''} the model no longer has, so it only acts on the ${left} still there. Pick its geometry again.`); else e(`“${o.name}” was set on geometry the model no longer has.`, 'Pick its geometry again, or turn it off.'); };
    for (const l of loads) report(l, ['scope']);
    for (const c of live(doc.connections)) report(c, ['a', 'b']);
    for (const c of live(doc.connections)) if (c.kind !== 'pointMass') { const side = ['a', 'b'].filter((k) => !(k === 'a' && c.ground) && FE.empty(doc, c[k])); if (side.length) warnings.push(`“${c.name}” has nothing picked on ${side.length > 1 ? 'either side' : side[0] === 'a' ? 'its first side' : 'its second side'}, so it has no effect.`); }
    const S = TR.schema.load, isSup = (l) => S[l.kind] && S[l.kind].group === 'Supports';
    for (const l of loads) { if (!S[l.kind]) { warnings.push(`“${l.name}” is a kind of load this version doesn’t know, so it was skipped.`); continue; } if (!S[l.kind].on.includes(a.type)) warnings.push(`“${l.name}” doesn’t apply to ${def ? def.label.toLowerCase() : a.type} and was ignored.`); }
    const pushes = loads.filter((l) => !isSup(l) && S[l.kind] && S[l.kind].on.includes(a.type)), moves = loads.some((l) => ['disp', 'remoteDisp'].includes(l.kind) && ['ux', 'uy', 'uz', 'rx', 'ry', 'rz'].some((k) => l[k] != null && l[k] !== '' && l[k] !== 0));
    if (a.type === 'static' && !pushes.length && !moves && !(a.from && ['thermal', 'thermalT'].includes((doc.analyses.find((q) => q.id === a.from) || {}).type)) && !live(doc.connections).some((c) => +c.preload || (c.kind === 'contact' && c.offset === 'offset' && +c.offBy))) warnings.push('Nothing pushes on the model: there is no load and no moved support, so the answer will be zero.');
    if (['harmonic', 'transient'].includes(a.type) && !pushes.length && !moves && !(a.set.v0 || []).some((v) => v)) warnings.push('There is no load in this analysis.');
    if (a.type === 'spectrum' && !loads.some((l) => l.kind === 'spectrumIn')) e('This analysis has no spectrum.', 'Add a spectrum input.');
    if (a.type === 'random' && !loads.some((l) => l.kind === 'psdIn')) e('This analysis has no vibration input.', 'Add a PSD base excitation.');
    if (def && def.needsFrom && !a.from) e(`${def.label} needs a static analysis to take its loads from.`, 'Pick one under “' + (def.fromLabel || 'From') + '”.');
    if (def && def.phys === 'heat' && !pushes.length) e('There is no temperature, flow or convection in this analysis.', 'Add at least one thermal load.');
    return { errors, warnings };
  };
  /* stop with a clear message when a part can drift away */
  FE.requireHeld = function (sys, what) {
    const m = what || sys.free; if (!m.length || sys.weakK || sys.relief) return;
    TR.fail(`Nothing stops the model from moving: ${FE.sayFree(sys, m)}.`, 'Add a support or a connection that holds it, or turn on weak springs or inertia relief in the analysis settings.');
  };

  /* A modal, harmonic or transient run that starts from a static one and has no supports of its own keeps the static one's, held where they are. */
  function borrowSupports(doc, a) {
    const S = TR.schema.load, sup = (l) => S[l.kind] && S[l.kind].group === 'Supports'; if (!a.from || !['modal', 'harmonic', 'transient'].includes(a.type) || live(a.loads).some(sup)) return '';
    const f = doc.analyses.find((q) => q.id === a.from), list = f && f.type === 'static' ? live(f.loads).filter((l) => sup(l) && S[l.kind].on.includes(a.type)) : []; if (!list.length) return '';
    const still = (l) => { const o = Object.assign({}, l); for (const k of ['ux', 'uy', 'uz', 'rx', 'ry', 'rz']) if (['disp', 'remoteDisp'].includes(l.kind) && o[k] != null && o[k] !== '') o[k] = 0; return o; };
    a.loads = [...a.loads, ...list.map(still)]; return `“${a.name}” has no supports of its own, so it used the ones from “${f.name}”.`;
  }

  TR.solve = async function (doc, geom, mesh, analysisId, ctx) {
    ctx = Object.assign({ progress() {}, async tick() {} }, ctx); ctx.results = ctx.results || {};
    const own = doc.analyses.find((q) => q.id === analysisId); if (!own) TR.fail('That analysis no longer exists.');
    const a = Object.assign({}, own); // a copy: supports may be lent to it below
    const fn = TR.solvers[a.type]; if (!fn) TR.fail(`This version can’t solve ${(TR.schema.analysis[a.type] || { label: a.type }).label.toLowerCase()} yet.`);
    if (a.from) { const f = doc.analyses.find((q) => q.id === a.from); if (!f) TR.fail(`“${a.name}” starts from an analysis that no longer exists.`, 'Pick another one in its settings.'); if (f.id === a.id) TR.fail(`“${a.name}” can’t start from itself.`); if (!ctx.results[f.id] || !ctx.results[f.id].sets) { ctx.progress({ phase: 'before', pct: 0, text: `Solving “${f.name}” first` }); ctx.results[f.id] = await TR.solve(doc, geom, mesh, f.id, ctx); } }
    const lent = borrowSupports(doc, a), c = FE.check(doc, geom, mesh, a);
    if (lent) c.warnings.unshift(lent);
    if (c.errors.length) TR.fail(c.errors.map((q) => q.text).join(' '), c.errors[0].hint);
    if (TR.la && TR.la.ready) await TR.la.ready();
    const t0 = Date.now(), res = await fn(doc, geom, mesh, a, ctx);
    res.analysis = a.id; res.type = a.type; res.warnings = [...new Set([...c.warnings, ...(res.warnings || [])])]; res.log = res.log || []; res.stats = res.stats || {}; if (res.stats.time == null) res.stats.time = (Date.now() - t0) / 1000;
    ctx.results[a.id] = res; return res;
  };
})();
