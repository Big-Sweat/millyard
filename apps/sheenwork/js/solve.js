/* The ray method for metal shapes much larger than the wavelength.
   1. Physical optics over every lit triangle, in closed form, with triangles cut up where another part shades them.
   2. Shooting and bouncing rays (Ling, Chou & Lee, IEEE Trans. Antennas Propag. 37, 1989): a grid of ray tubes follows the reflections, and from the second
      hit on each tube's current radiates to the receiver.
   3. Edges: what physical optics misses at a sharp edge, from the exact infinite wedge minus the physical optics wedge
      (Ufimtsev's physical theory of diffraction; wedge from Keller, J. Opt. Soc. Am. 52, 1962), put on the edge as equivalent currents.
   Coatings reflect each polarisation by its own amount at each angle (js/coat.js); the surface then carries both currents, J = n x H and M = -n x E.
   Left out: waves creeping round the dark side, edge to edge diffraction, corner tips, travelling waves.
   solve(model, tx, jobs) -> for each job { k, rx }: [HH, VV, HV, VH] as re, im pairs (first letter receives). Amplitude F in metres, sigma = 4 pi |F|^2
   1 and 2 run compiled (src/rays.c) unless o.note asks for every share, or o.plain for the version below. */
(function () {
  'use strict';
  const SW = globalThis.SW, { po } = SW, ray = (SW.ray = {}), TAU = 2 * Math.PI, out = [0, 0];

  /* wedge of exterior angle n pi, incoming from angle b, leaving at a, both measured from the first face: [soft, hard] minus physical optics.
     re, rh: how each face reflects, [first face, last face] of [re, im], for E and H along the edge; metal is -1 and +1. For coatings the mirror terms are scaled by
     these, a rule of thumb (after Luebbers, IEEE Trans. AP-32, 1984) that is right at the mirror and shadow lines and rough elsewhere.  -> soft re im, hard re im */
  const METAL = [[[-1, 0], [-1, 0]], [[1, 0], [1, 0]]], four = [0, 0, 0, 0];
  ray.fringe = function (n, a, b, faces) {
    /* the pieces blow up together at the mirror and shadow lines and cancel; step a hair off them */
    const e = 2e-5; for (const c of [Math.PI - b, Math.PI + b, 2 * n * Math.PI - Math.PI - b, b - Math.PI]) if (Math.abs(a - c) < e) a = c + (c > n * Math.PI / 2 ? -e : e);
    const s = Math.sin(Math.PI / n) / n, c = Math.cos(Math.PI / n), p = s / (c - Math.cos((a - b) / n)), cot = (x) => 1 / Math.tan(x), q0 = (cot((Math.PI - a - b) / (2 * n)) ) / (-2 * n), q1 = cot((Math.PI + a + b) / (2 * n)) / (-2 * n);
    faces = faces || METAL;
    for (let w = 0; w < 2; w++) {
      const R = faces[w]; let re = p + q0 * R[0][0] + q1 * R[1][0], im = q0 * R[0][1] + q1 * R[1][1];
      const face = (x, y, r) => { if (y > 0 && y < Math.PI) { const d = Math.cos(x) + Math.cos(y), sy = Math.sin(y), sx = Math.sin(x); re += ((1 + r[0]) * sx - (1 - r[0]) * sy) / (2 * d); im += (r[1] * (sx + sy)) / (2 * d); } };
      face(a, b, R[0]); face(n * Math.PI - a, n * Math.PI - b, R[1]); four[2 * w] = re; four[2 * w + 1] = im;
    }
    return four;
  };

  /* When the wave skims along a face the wedge has no end to stop it, and forward of the edge the formula runs off to infinity. A real face is finite and
     physical optics already holds its shadow, so the edge is held to this size there. Straight back to the radar it never gets this large. */
  ray.most = 1.5;

  ray.solve = function (M, tx, jobs, o) {
    o = o || {}; const { fc, tree } = M, { V, N, A } = fc, kmax = Math.max(...jobs.map((j) => j.k)), lam = TAU / kmax, ki = tx.r.map((v) => -v), [kx, ky, kz] = ki, eps = M.size * 1e-7, on = { bounces: o.bounces === undefined ? 6 : o.bounces, edges: o.edges !== false }, coated = SW.coat.on(o.layers), tables = new Map(), table = (k) => { if (!coated) return null; let t = tables.get(k); if (!t) tables.set(k, (t = SW.coat.table(o.layers, k))); return t; };
    const hH = SW.cross(ki, tx.H), hV = SW.cross(ki, tx.V), R = jobs.map(() => new Float64Array(8)), note = o.note, G = jobs.map((j) => ({ k: j.k, s: j.rx.r, w: [0, 1, 2].map((c) => j.k * (j.rx.r[c] - ki[c])), c: [SW.cross(hH, j.rx.H), SW.cross(hV, j.rx.V), SW.cross(hV, j.rx.H), SW.cross(hH, j.rx.V)], rx: j.rx, T: table(j.k) }));
    const seen = (x, y, z, nx, ny, nz) => mesh.ray(tree, x + eps * nx, y + eps * ny, z + eps * nz, -kx, -ky, -kz, eps, true) < 0, mesh = SW.mesh;
    let rays = 0; const plain = !!(o.note || o.plain || o.patch), RR = [0, 0, 0, 0];
    /* across the plane of incidence and along it, on a surface with normal n hit along d */
    const frame = (d, n) => { let s = SW.cross(d, n), l = Math.hypot(...s); if (l < 1e-9) { s = SW.cross(Math.abs(n[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0], n); l = Math.hypot(...s); } s = s.map((v) => v / l); return { s, t: SW.cross(n, s), cs: -SW.dot(d, n) }; };
    /* what a coated patch sends along g.s for polarisation e, given E along s (a) and H along s (b), both complex: half of e.J + (r x e).M */
    const coatPart = (g, fr, a, b, e, R) => {
      const q = SW.cross(g.s, e), { s, t, cs } = fr, c = SW.cx, r1 = [R[0], R[1]], r2 = [R[2], R[3]], less = (r) => [1 - r[0], -r[1]], more = (r) => [1 + r[0], r[1]];
      return c.scale(c.add(c.mul(a, c.sub(c.scale(less(r1), cs * SW.dot(e, s)), c.scale(more(r1), SW.dot(q, t)))), c.mul(b, c.add(c.scale(more(r2), SW.dot(e, t)), c.scale(less(r2), cs * SW.dot(q, s))))), 0.5);
    };

    /* ---- 1. lit triangles ---- */
    const add = (t, sg, q, area) => { // corner coordinates q[0..8]
      const nx = sg * N[3 * t], ny = sg * N[3 * t + 1], nz = sg * N[3 * t + 2], fr = coated && frame(ki, [nx, ny, nz]);
      for (let i = 0; i < G.length; i++) {
        const { k, w, c } = G[i], m = po.mean(w[0] * q[0] + w[1] * q[1] + w[2] * q[2], w[0] * q[3] + w[1] * q[4] + w[2] * q[5], w[0] * q[6] + w[1] * q[7] + w[2] * q[8]), f = (k / TAU) * area, re = f * m[1], im = -f * m[0], r = R[i];
        if (coated) { SW.coat.look(G[i].T, fr.cs, RR); for (let p = 0; p < 4; p++) { const rv = p === 1 || p === 3, tv = p === 1 || p === 2, w = coatPart(G[i], fr, [SW.dot(tv ? tx.V : tx.H, fr.s), 0], [SW.dot(tv ? hV : hH, fr.s), 0], rv ? G[i].rx.V : G[i].rx.H, RR), x = w[0] * re - w[1] * im, y = w[0] * im + w[1] * re; r[2 * p] += x; r[2 * p + 1] += y; if (note && !i) note(t, p, x, y, (q[0] + q[3] + q[6]) / 3, (q[1] + q[4] + q[7]) / 3, (q[2] + q[5] + q[8]) / 3); } continue; }
        for (let p = 0; p < 4; p++) { const g = nx * c[p][0] + ny * c[p][1] + nz * c[p][2]; r[2 * p] += g * re; r[2 * p + 1] += g * im; if (note && !i) note(t, p, g * re, g * im, (q[0] + q[3] + q[6]) / 3, (q[1] + q[4] + q[7]) / 3, (q[2] + q[5] + q[8]) / 3); }
      }
    };
    const big = M.size / 16, small = Math.max(lam / (o.shade || 12), M.size / 1500), fine = o.patch || Infinity;
    const cut = (t, sg, q, area) => {
      const side = Math.max(Math.hypot(q[3] - q[0], q[4] - q[1], q[5] - q[2]), Math.hypot(q[6] - q[0], q[7] - q[1], q[8] - q[2]), Math.hypot(q[6] - q[3], q[7] - q[4], q[8] - q[5])), nx = sg * N[3 * t], ny = sg * N[3 * t + 1], nz = sg * N[3 * t + 2]; let split = side > fine;
      if (!split && M.dent) {
        const at = (a, b, c) => seen(a * q[0] + b * q[3] + c * q[6], a * q[1] + b * q[4] + c * q[7], a * q[2] + b * q[5] + c * q[8], nx, ny, nz); rays += 4;
        if (side < small) { if (!at(1 / 3, 1 / 3, 1 / 3)) return; }
        else { const a = at(0.98, 0.01, 0.01), b = at(0.01, 0.98, 0.01), c = at(0.01, 0.01, 0.98), d = at(1 / 3, 1 / 3, 1 / 3), sum = a + b + c + d; if (sum === 0 && side <= big) return; split = side > big || sum !== 4; }
      }
      if (!split) return add(t, sg, q, area);
      const h = (i, j) => [(q[i] + q[j]) / 2, (q[i + 1] + q[j + 1]) / 2, (q[i + 2] + q[j + 2]) / 2], ab = h(0, 3), bc = h(3, 6), ca = h(6, 0), a = [q[0], q[1], q[2]], b = [q[3], q[4], q[5]], c = [q[6], q[7], q[8]];
      /* long thin triangles are halved across the long side, others cut in four */
      const lab = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), lbc = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]), lca = Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
      if (Math.min(lab, lbc, lca) < 0.4 * side) { if (lab === side) { cut(t, sg, [...a, ...ab, ...c], area / 2); cut(t, sg, [...ab, ...b, ...c], area / 2); } else if (lbc === side) { cut(t, sg, [...a, ...b, ...bc], area / 2); cut(t, sg, [...a, ...bc, ...c], area / 2); } else { cut(t, sg, [...a, ...b, ...ca], area / 2); cut(t, sg, [...ca, ...b, ...c], area / 2); } return; }
      cut(t, sg, [...a, ...ab, ...ca], area / 4); cut(t, sg, [...ab, ...b, ...bc], area / 4); cut(t, sg, [...ca, ...bc, ...c], area / 4); cut(t, sg, [...ab, ...bc, ...ca], area / 4);
    };
    const fast = plain ? null : ray.engine(M, tx, G, { ki, hH, hV, eps, small, big, bounces: on.bounces }); if (fast) rays += fast.light();
    if (plain) for (let t = 0; t < fc.n; t++) { const d = N[3 * t] * kx + N[3 * t + 1] * ky + N[3 * t + 2] * kz; if (Math.abs(d) < 1e-12 || (M.closed && d > 0)) continue; cut(t, d > 0 ? -1 : 1, V.subarray(9 * t, 9 * t + 9), A[t]); }

    /* ---- 2. bounces ---- */
    if (M.dent && on.bounces > 1) {
      /* the grid is turned off the horizontal so its rows don't line up with the edges of the shape */
      const cg = Math.cos(0.3), sg = Math.sin(0.3), u = tx.H.map((q, i) => cg * q + sg * tx.V[i]), v = tx.V.map((q, i) => cg * q - sg * tx.H[i]), lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; let back = Infinity; for (let i = 0; i < M.P.length; i += 3) { const p = [M.P[i], M.P[i + 1], M.P[i + 2]], a = SW.dot(p, u), b = SW.dot(p, v); lo[0] = Math.min(lo[0], a); hi[0] = Math.max(hi[0], a); lo[1] = Math.min(lo[1], b); hi[1] = Math.max(hi[1], b); back = Math.min(back, SW.dot(p, ki)); } back -= M.size * 0.01;
      const want = Math.min(o.tube || lam / 8, M.size / 150), nu = Math.max(1, Math.ceil((hi[0] - lo[0]) / want)), nv = Math.max(1, Math.ceil((hi[1] - lo[1]) / want)), du = (hi[0] - lo[0]) / nu, dv = (hi[1] - lo[1]) / nv; ray.tubes = nu * nv; if (fast) rays += fast.bounce({ du, dv, nu, nv, lo, back, u, v });
      const D = new Float64Array(3), H1 = new Float64Array(3), H2 = new Float64Array(3), U = new Float64Array(3), W = new Float64Array(3), mirror = (x, a, b, c) => { const s = 2 * (x[0] * a + x[1] * b + x[2] * c); x[0] -= s * a; x[1] -= s * b; x[2] -= s * c; };
      const field = coated && G.map(() => null); if (plain) for (let iu = 0; iu < nu; iu++) for (let iv = 0; iv < nv; iv++) {
        const a = lo[0] + (iu + 0.5) * du, b = lo[1] + (iv + 0.5) * dv; let x = a * u[0] + b * v[0] + back * kx, y = a * u[1] + b * v[1] + back * ky, z = a * u[2] + b * v[2] + back * kz, path = back;
        for (let c = 0; c < 3; c++) { D[c] = ki[c]; H1[c] = hH[c]; H2[c] = hV[c]; U[c] = u[c] * du; W[c] = v[c] * dv; }
        for (let hop = 1; hop <= on.bounces; hop++) {
          const t = mesh.ray(tree, x, y, z, D[0], D[1], D[2], eps, false); rays++; if (t < 0) break; const far = mesh.hit.t; x += far * D[0]; y += far * D[1]; z += far * D[2]; path += far;
          let nx = N[3 * t], ny = N[3 * t + 1], nz = N[3 * t + 2], dn = D[0] * nx + D[1] * ny + D[2] * nz; if (dn > 0) { if (M.closed) break; nx = -nx; ny = -ny; nz = -nz; dn = -dn; } if (dn > -1e-6) break;
          const nn = [nx, ny, nz], dd = coated && [D[0], D[1], D[2]], fr = coated && frame(dd, nn), sE = coated && SW.cross(dd, fr.s); if (coated && hop === 1) for (let i = 0; i < G.length; i++) field[i] = [hH, hV].map((h) => h.map((v) => [v, 0])); const onto = (h, v) => [0, 1].map((q) => h[0][q] * v[0] + h[1][q] * v[1] + h[2][q] * v[2]); // field: H in the tube, complex, for each job
          if (hop > 1) {
            const area = (du * dv) / -dn, su = (U[0] * nx + U[1] * ny + U[2] * nz) / dn, sw = (W[0] * nx + W[1] * ny + W[2] * nz) / dn; // tube sides laid on the surface: U - D su
            for (let i = 0; i < G.length; i++) {
              const g = G[i], s = g.s, k = g.k; if (s[0] * nx + s[1] * ny + s[2] * nz > 1e-9 && (rays++, mesh.ray(tree, x + eps * nx, y + eps * ny, z + eps * nz, s[0], s[1], s[2], eps, true) >= 0)) continue;
              const qx = k * (s[0] - D[0]), qy = k * (s[1] - D[1]), qz = k * (s[2] - D[2]), qd = qx * D[0] + qy * D[1] + qz * D[2], pa = (qx * U[0] + qy * U[1] + qz * U[2] - su * qd) / 2, pb = (qx * W[0] + qy * W[1] + qz * W[2] - sw * qd) / 2, sa = Math.abs(pa) < 1e-4 ? 1 : Math.sin(pa) / pa, sb = Math.abs(pb) < 1e-4 ? 1 : Math.sin(pb) / pb;
              const ph = k * (s[0] * x + s[1] * y + s[2] * z - path), f = (k / TAU) * area * sa * sb, re = f * Math.sin(ph), im = -f * Math.cos(ph), eH = g.rx.H, eV = g.rx.V, r = R[i];
              if (coated) { SW.coat.look(g.T, fr.cs, RR); for (let p = 0; p < 4; p++) { const rv = p === 1 || p === 3, tv = p === 1 || p === 2, h = field[i][tv ? 1 : 0], w = coatPart(g, fr, onto(h, sE), onto(h, fr.s), rv ? eV : eH, RR), xr = w[0] * re - w[1] * im, xi = w[0] * im + w[1] * re; r[2 * p] += xr; r[2 * p + 1] += xi; if (note && !i) note(t, p, xr, xi, x, y, z); } continue; }
              /* e . (n x h) */
              const aH = [ny * H1[2] - nz * H1[1], nz * H1[0] - nx * H1[2], nx * H1[1] - ny * H1[0]], aV = [ny * H2[2] - nz * H2[1], nz * H2[0] - nx * H2[2], nx * H2[1] - ny * H2[0]], w = [SW.dot(eH, aH), SW.dot(eV, aV), SW.dot(eH, aV), SW.dot(eV, aH)];
              for (let p = 0; p < 4; p++) { r[2 * p] += w[p] * re; r[2 * p + 1] += w[p] * im; if (note && !i) note(t, p, w[p] * re, w[p] * im, x, y, z); }
            }
          }
          if (coated) { const out = dd.map((v, c) => v - 2 * SW.dot(dd, nn) * nn[c]), sR = SW.cross(out, fr.s); for (let i = 0; i < G.length; i++) { SW.coat.look(G[i].T, fr.cs, RR); field[i] = field[i].map((h) => { const e = SW.cx.mul(onto(h, sE), [RR[0], RR[1]]), m = SW.cx.mul(onto(h, fr.s), [RR[2], RR[3]]); return [0, 1, 2].map((c) => [e[0] * sR[c] + m[0] * fr.s[c], e[1] * sR[c] + m[1] * fr.s[c]]); }); } }
          mirror(D, nx, ny, nz); mirror(H1, nx, ny, nz); mirror(H2, nx, ny, nz); mirror(U, nx, ny, nz); mirror(W, nx, ny, nz); x += eps * nx; y += eps * ny; z += eps * nz;
        }
      }
    }

    /* ---- 3. edges ---- */
    if (on.edges) for (const e of M.edges) {
      const t = e.t, ti = -SW.dot(ki, t), sb2 = 1 - ti * ti; if (sb2 < 1e-3) continue; let x = e.x, y, n = 2;
      if (e.x2) { const c = SW.dot(e.x, e.x2), al = Math.acos(Math.max(-1, Math.min(1, c))); n = 2 - al / Math.PI; y = [0, 1, 2].map((i) => -(e.x2[i] - c * e.x[i])); const l = Math.hypot(...y); y = l < 1e-6 ? e.y : y.map((v) => v / l); } else y = e.y;
      const angle = (d) => { const a = Math.atan2(SW.dot(d, y), SW.dot(d, x)); return a < 0 ? a + TAU : a; }, b = angle(tx.r); if (b >= n * Math.PI) continue;
      /* how much of the edge the radar sees */
      const off = [0, 1, 2].map((i) => -(x[i] + (e.x2 ? e.x2[i] : 0))), ol = Math.hypot(...off), lift = ol > 1e-6 ? off.map((v) => v / ol) : y; const bits = M.dent ? Math.max(1, Math.min(64, Math.ceil(e.L / Math.max(lam, M.size / 60)))) : 1, l = e.L / bits;
      const zi = [SW.dot(tx.H, t), SW.dot(tx.V, t)], hz = [SW.dot(hH, t), SW.dot(hV, t)];
      for (let q = 0; q < bits; q++) {
        const at = (q + 0.5) * l, px = e.a[0] + at * t[0], py = e.a[1] + at * t[1], pz = e.a[2] + at * t[2]; if (M.dent) { const g = 1e-5 * M.size; rays++; if (mesh.ray(tree, px + g * lift[0], py + g * lift[1], pz + g * lift[2], -kx, -ky, -kz, eps, true) >= 0) continue; }
        for (let i = 0; i < G.length; i++) {
          const g = G[i], s = g.s, ts = SW.dot(s, t), ss2 = 1 - ts * ts; if (ss2 < 1e-3) continue; const a = angle(s); if (a >= n * Math.PI) continue;
          let faces = null; if (coated) { const of = (x) => { const o = SW.coat.look(g.T, Math.max(1e-6, Math.sin(Math.max(0, Math.min(Math.PI, x)))), [0, 0, 0, 0]); return o; }, p = of(b), q = e.x2 ? of(n * Math.PI - b) : p; faces = [[[p[0], p[1]], [q[0], q[1]]], [[p[2], p[3]], [q[2], q[3]]]]; }
          const w = ray.fringe(n, a, b, faces), hold = (x, y) => { const m = Math.hypot(x, y), s = m > ray.most ? ray.most / m : 1; return [x * s, y * s]; }, [f, fi] = hold(w[0], w[1]), [h, hi] = hold(w[2], w[3]), pl = (SW.dot(g.w, t) * l) / 2, sc = Math.abs(pl) < 1e-4 ? 1 : Math.sin(pl) / pl, ph = g.w[0] * px + g.w[1] * py + g.w[2] * pz, m = (l * sc) / (TAU * Math.sqrt(sb2 * ss2)), re = m * Math.cos(ph), im = m * Math.sin(ph), st = SW.cross(s, t), eH = g.rx.H, eV = g.rx.V, r = R[i];
          const eh = SW.dot(eH, t), ev = SW.dot(eV, t), mh = SW.dot(eH, st), mv = SW.dot(eV, st), both = (f, h) => [f * zi[0] * eh - h * hz[0] * mh, f * zi[1] * ev - h * hz[1] * mv, f * zi[1] * eh - h * hz[1] * mh, f * zi[0] * ev - h * hz[0] * mv], z = both(f, h), y = coated ? both(fi, hi) : null;
          for (let p = 0; p < 4; p++) { const xr = z[p] * re - (y ? y[p] * im : 0), xi = z[p] * im + (y ? y[p] * re : 0); r[2 * p] += xr; r[2 * p + 1] += xi; if (note && !i) note(-1, p, xr, xi, px, py, pz); }
        }
      }
    }
    if (fast) fast.collect(R); ray.rays = rays; return R;
  };
  /* the compiled version: the shape is copied in once and kept, the rest is written afresh for each solve */
  const shapes = new WeakMap();
  ray.engine = function (M, tx, G, o) {
    let e = shapes.get(M.tree); const f = M.fc;
    if (!e) { const m = SW.fast.rays(), at = [f.V, f.N, f.A, M.tree.box, M.tree.node, M.tree.order, M.tree.X].map((v) => m.put(v)), shape = m.room(m.x.sizes(0)), set = m.room(m.x.sizes(1)), U = m.u32(shape, 8); U.set([at[0], at[1], at[2], f.n, at[3], at[4], at[5], at[6]]); m.f64(shape + 32, 1)[0] = M.size; m.u32(shape + 40, 2).set([M.closed ? 1 : 0, M.dent ? 1 : 0]); shapes.set(M.tree, (e = { m, shape, set, jobs: 0, field: 0, tables: 0, most: 0, tabs: 0 })); }
    const { m } = e, each = m.x.sizes(2), T = [...new Set(G.map((g) => g.T).filter(Boolean))], long = 4 * (SW.coat.steps + 2); if (G.length > e.most) { e.most = G.length; e.jobs = m.room(each * G.length); e.field = m.room(96 * G.length); } if (T.length > e.tabs) { e.tabs = T.length; e.tables = m.room(8 * long * T.length); }
    T.forEach((t, i) => m.f64(e.tables + 8 * long * i, long).set(t)); G.forEach((g, i) => { const at = e.jobs + each * i, D = m.f64(at, 33); D.fill(0); D[0] = g.k; D.set(g.s, 1); D.set(g.rx.H, 4); D.set(g.rx.V, 7); D.set(g.w, 10); g.c.forEach((v, q) => D.set(v, 13 + 3 * q)); m.u32(at + 264, 1)[0] = g.T ? e.tables + 8 * long * T.indexOf(g.T) : 0; });
    const D = m.f64(e.set, 29), U = m.u32(e.set + 8 * 29, 5); D.fill(0); [o.ki, tx.H, tx.V, o.hH, o.hV].forEach((v, q) => D.set(v, 3 * q)); D.set([o.eps, o.small, o.big], 15); U.set([G.length, 0, 0, o.bounces, SW.coat.steps]);
    const count = () => m.f64(e.set + 8 * 32, 1)[0];
    return { light() { m.x.light(e.shape, e.set, e.jobs); return count(); }, bounce(q) { D.set([q.du, q.dv, q.lo[0], q.lo[1], q.back, ...q.u, ...q.v], 18); U[1] = q.nu; U[2] = q.nv; m.x.bounce(e.shape, e.set, e.jobs, e.field); return count(); }, collect(R) { G.forEach((g, i) => { const v = m.f64(e.jobs + each * i + 200, 8); for (let c = 0; c < 8; c++) R[i][c] += v[c]; }); } };
  };
  ray.sigma = (r) => [0, 1, 2, 3].map((p) => 4 * Math.PI * (r[2 * p] * r[2 * p] + r[2 * p + 1] * r[2 * p + 1]));
  /* same spot radar at one frequency: [HH, VV, HV, VH] in m^2 */
  ray.mono = (M, f, L, o) => ray.sigma(ray.solve(M, L, [{ k: (TAU * f) / SW.c0, rx: L }], o)[0]);
})();
