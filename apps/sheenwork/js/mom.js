/* Full-wave solver: the method of moments on a triangle mesh, for metal, bare or coated.
   Unknowns are the surface currents crossing each inner edge (Rao, Wilton & Glisson, IEEE Trans. AP-30, 1982). Closed shapes use the electric and
   magnetic equations together, so there are no false resonances; open sheets use the electric one alone.
   Everything is divided by the impedance of free space, so currents come out in V/m per 1 V/m of incoming wave.

   A coating is a surface impedance (Senior & Volakis, Approximate Boundary Conditions in Electromagnetics, 1995), with a second term for waves that run along the
   surface: E = z0 J - (z1 / k^2) grad div J, where z0 is the coating's impedance head on and z1 how much it changes by the time the wave skims it. The electric
   current J then brings a magnetic current M = -n x E, which is fitted onto the same edge functions, so the unknowns stay the same and both equations still work together.

   The work runs on any number of workers at once, all calling mom.run with the same shared arrays and their own rank. The heavy loops are compiled (src/wave.c):
   each worker copies tiles of the shared matrix into its own small memory, works on them there and copies them back. */
(function () {
  'use strict';
  const SW = globalThis.SW, mom = (SW.mom = {}), PI = Math.PI;
  mom.mix = 0.8; // share of the electric equation on closed shapes

  /* one unknown per pair of triangles that meet at an edge; where three or more meet, the first is paired with each of the others */
  mom.basis = function (m) {
    const { P, T } = m, NV = P.length / 3, n = T.length / 3, at = new Map();
    for (let t = 0; t < n; t++) for (let c = 0; c < 3; c++) { const a = T[3 * t + ((c + 1) % 3)], b = T[3 * t + ((c + 2) % 3)], k = a < b ? a * NV + b : b * NV + a, l = at.get(k); if (l) l.push(3 * t + c); else at.set(k, [3 * t + c]); }
    const E = []; for (const [k, l] of at) for (let i = 1; i < l.length; i++) { const a = Math.floor(k / NV), b = k % NV; E.push([l[0], l[i], Math.hypot(P[3 * a] - P[3 * b], P[3 * a + 1] - P[3 * b + 1], P[3 * a + 2] - P[3 * b + 2])]); }
    /* neighbours in space get neighbouring numbers, so a block of rows touches few triangles */
    let lo = [1e300, 1e300, 1e300], hi = [-1e300, -1e300, -1e300]; for (let i = 0; i < P.length; i++) { const c = i % 3; lo[c] = Math.min(lo[c], P[i]); hi[c] = Math.max(hi[c], P[i]); }
    const s = 1023 / (Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1), spread = (v) => { let r = 0; for (let i = 0; i < 10; i++) if (v & (1 << i)) r += 8 ** i; return r; };
    const key = (e) => { const t = 3 * Math.floor(e[0] / 3); let r = 0; for (let c = 0; c < 3; c++) r += spread(Math.floor(((P[3 * T[t] + c] + P[3 * T[t + 1] + c] + P[3 * T[t + 2] + c]) / 3 - lo[c]) * s)) * 2 ** c; return r; };
    const o = E.map((e) => [key(e), e]).sort((a, b) => a[0] - b[0]).map((q) => q[1]), N = o.length;
    /* tri lists: for each triangle its (unknown, corner, sign * length) */
    const count = new Uint32Array(n + 1); for (const e of o) { count[Math.floor(e[0] / 3) + 1]++; count[Math.floor(e[1] / 3) + 1]++; } for (let i = 0; i < n; i++) count[i + 1] += count[i];
    const fill = count.slice(), who = new Uint32Array(2 * N), corner = new Uint8Array(2 * N), len = new Float64Array(2 * N), tri = new Uint32Array(2 * N);
    o.forEach((e, u) => [0, 1].forEach((q) => { const t = Math.floor(e[q] / 3), k = fill[t]++; who[k] = u; corner[k] = e[q] % 3; len[k] = q ? -e[2] : e[2]; tri[2 * u + q] = t; }));
    return { N, start: count, who, corner, len, tri };
  };

  /* bytes needed: the matrix, right-hand sides, and each worker's own space */
  mom.bytes = (N, sides, wide, crew, coated) => (wide ? 16 : 8) * N * N + 16 * N * sides + (crew || 1) * N * (coated ? 3500 : 2600);
  mom.wide = (N) => N <= 4000; // full double precision while it is cheap

  /* quadrature on a triangle: barycentric points and weights that add to 1 */
  const Q3 = [[2 / 3, 1 / 6, 1 / 6, 1 / 3], [1 / 6, 2 / 3, 1 / 6, 1 / 3], [1 / 6, 1 / 6, 2 / 3, 1 / 3]], s15 = Math.sqrt(15), a1 = (6 - s15) / 21, a2 = (6 + s15) / 21, w1 = (155 - s15) / 1200, w2 = (155 + s15) / 1200;
  const Q7 = [[1 / 3, 1 / 3, 1 / 3, 9 / 40], [1 - 2 * a1, a1, a1, w1], [a1, 1 - 2 * a1, a1, w1], [a1, a1, 1 - 2 * a1, w1], [1 - 2 * a2, a2, a2, w2], [a2, 1 - 2 * a2, a2, w2], [a2, a2, 1 - 2 * a2, w2]];
  const points = (fc, Q) => { const n = fc.n, m = Q.length, X = new Float64Array(3 * m * n); for (let t = 0; t < n; t++) for (let q = 0; q < m; q++) for (let c = 0; c < 3; c++) X[3 * (m * t + q) + c] = Q[q][0] * fc.V[9 * t + c] + Q[q][1] * fc.V[9 * t + 3 + c] + Q[q][2] * fc.V[9 * t + 6 + c]; return X; };

  /* exact integrals of 1/R, (r' - r)/R and grad(1/R) over a flat triangle, seen from r  (Wilton et al., IEEE Trans. AP-32, 1984; Graglia, AP-41, 1993) */
  const st = new Float64Array(7);
  function still(V, o, nx, ny, nz, x, y, z) {
    const d = nx * (x - V[o]) + ny * (y - V[o + 1]) + nz * (z - V[o + 2]), D = Math.abs(d); let one = 0, turn = 0, vx = 0, vy = 0, vz = 0, gx = 0, gy = 0, gz = 0;
    for (let e = 0; e < 3; e++) {
      const a = o + 3 * e, b = o + 3 * ((e + 1) % 3), ax = V[a] - x, ay = V[a + 1] - y, az = V[a + 2] - z, bx = V[b] - x, by = V[b + 1] - y, bz = V[b + 2] - z; let sx = bx - ax, sy = by - ay, sz = bz - az; const L = 1 / Math.sqrt(sx * sx + sy * sy + sz * sz); sx *= L; sy *= L; sz *= L;
      const mx = sy * nz - sz * ny, my = sz * nx - sx * nz, mz = sx * ny - sy * nx, h = ax * mx + ay * my + az * mz, p = ax * sx + ay * sy + az * sz, q = bx * sx + by * sy + bz * sz, A = Math.sqrt(ax * ax + ay * ay + az * az), B = Math.sqrt(bx * bx + by * by + bz * bz), r2 = h * h + d * d;
      let f = 0; if (r2 > 1e-24 / (L * L)) { f = p + q > 0 ? Math.log((B + q) / (A + p)) : Math.log((A - p) / (B - q)); turn += Math.atan2(h * q, r2 + D * B) - Math.atan2(h * p, r2 + D * A); }
      one += h * f; const g = 0.5 * (r2 * f + q * B - p * A); vx += mx * g; vy += my * g; vz += mz * g; gx -= mx * f; gy -= my * f; gz -= mz * f;
    }
    const s = d > 0 ? -turn : d < 0 ? turn : 0; one -= D * turn;
    /* (r' - r) = (r' - foot) - d n */
    st[0] = one; st[1] = vx - d * nx * one; st[2] = vy - d * ny * one; st[3] = vz - d * nz * one; st[4] = gx + s * nx; st[5] = gy + s * ny; st[6] = gz + s * nz;
  }

  /* ---- workers in step: c = shared counters.  0 stop asked, 1 arrived, 2 round, 3 next job, 4 a worker failed, 5 stop agreed, 6 done so far, 7 total */
  const team = (mom.team = function (c, rank, size) {
    const wait = () => { // the last one in clears the job counter and opens the gate
      const g = Atomics.load(c, 2); if (Atomics.add(c, 1, 1) === size - 1) { Atomics.store(c, 1, 0); Atomics.store(c, 3, 0); Atomics.store(c, 5, Atomics.load(c, 0)); Atomics.add(c, 2, 1); if (size > 1) Atomics.notify(c, 2); }
      else { let i = 0; while (Atomics.load(c, 2) === g) if (++i > 3000) { if (Atomics.load(c, 4)) throw Error('Another worker failed.'); Atomics.wait(c, 2, g, 200); } }
      if (Atomics.load(c, 5)) throw Error('stopped');
    };
    return { rank, size, wait, next: () => Atomics.add(c, 3, 1) };
  });

  /* ---- the matrix, a block of rows at a time: far pairs compiled, near ones here with exact integrals ---- */
  const ROWS = 48; // the same as card.rows
  function fill(g, S, k, A, w, zs, done) {
    const { fc, X7 } = g, { start, who, corner, len, tri, N } = g.b, n = fc.n, V = fc.V, NN = fc.N, AA = fc.A, mix = g.closed ? mom.mix : 1, mag = 1 - mix, seen = new Int32Array(n).fill(-1), i4 = 1 / (4 * PI), acc = new Float64Array(18), ac2 = new Float64Array(18);
    const m = SW.fast.wave(), wide = A instanceof Float64Array, soa = [0, 1, 2].map((c) => { const a = new Float64Array(3 * n + 2); for (let i = 0; i < 3 * n; i++) a[i] = g.X3[3 * i + c]; return m.put(a); }), at = [V, NN, g.cen, g.rad].map((v) => m.put(v)), lens = m.put(len), tab = [start, who, Uint32Array.from(corner)].map((v) => m.put(v));
    const gr = zs && mom.gram(g), Gc = gr && [gr.col, gr.gram, gr.col2, gr.turn, gr.bend].map((v) => m.put(v)), geo = m.room(128), list = m.room(4 * n), zp = m.room(16 * ROWS * N), z2 = zs ? m.room(16 * ROWS * N) : zp, wk = zs ? m.room(16 * 5 * (N + 2)) : 0, sp = wide ? 0 : m.room(8 * ROWS * N);
    const U = m.u32(geo, 32), D = m.f64(geo, 16); U.set([n, N, at[0], at[1], at[2], at[3], soa[0], soa[1], soa[2], lens, tab[0], tab[1], tab[2]]); D.set([k, mix, mag], 7); U[20] = zs ? 1 : 0;
    const Z = m.f64(zp, 2 * ROWS * N), Z2 = m.f64(z2, 2 * ROWS * N), near = m.u32(list, n), [zr, zi] = zs ? zs[0] : [0, 0], [yr, yi] = zs ? zs[1] : [0, 0];
    /* one pair of close triangles, seven points on each */
    const pair = (p, q, lo, hi) => {
      const p0 = start[p], p1 = start[p + 1], q0 = start[q], q1 = start[q + 1], nx = NN[3 * p], ny = NN[3 * p + 1], nz = NN[3 * p + 2], Aq = AA[q], self = p === q; acc.fill(0); ac2.fill(0);
      for (let i = 0; i < 7; i++) {
        const o = 3 * (7 * p + i), x = X7[o], y = X7[o + 1], z = X7[o + 2]; let sr = 0, si = 0, vxr = 0, vyr = 0, vzr = 0, vxi = 0, vyi = 0, vzi = 0, gxr = 0, gyr = 0, gzr = 0, gxi = 0, gyi = 0, gzi = 0;
        for (let j = 0; j < 7; j++) {
          const e = 3 * (7 * q + j), rx = X7[e] - x, ry = X7[e + 1] - y, rz = X7[e + 2] - z, R = Math.sqrt(rx * rx + ry * ry + rz * rz), a = k * R, wt = Q7[j][3] * Aq; let gr, gi, hr, hi2; // G less 1/R, and the factor h in grad G = h (r' - r)
          if (a < 1e-3) { gr = (-k * a) / 2; gi = -k; hr = k * k * (R > 0 ? 0.5 / R : 0); hi2 = (-k * k * k) / 3; } else { const c = Math.cos(a), s = Math.sin(a), ir = 1 / R; gr = (c - 1) * ir; gi = -s * ir; hr = (c + a * s - 1) * ir * ir * ir; hi2 = (a * c - s) * ir * ir * ir; }
          gr *= wt; gi *= wt; sr += gr; si += gi; vxr += rx * gr; vyr += ry * gr; vzr += rz * gr; vxi += rx * gi; vyi += ry * gi; vzi += rz * gi; hr *= wt; hi2 *= wt; gxr += rx * hr; gyr += ry * hr; gzr += rz * hr; gxi += rx * hi2; gyi += ry * hi2; gzi += rz * hi2;
        }
        still(V, 9 * q, NN[3 * q], NN[3 * q + 1], NN[3 * q + 2], x, y, z); sr += st[0]; vxr += st[1]; vyr += st[2]; vzr += st[3]; gxr += st[4]; gyr += st[5]; gzr += st[6];
        const wi = Q7[i][3] * i4; // f = len (r - corner) / 2A on each side; areas cancel with the outer weights
        for (let v = q0; v < q1; v++) {
          const c = 9 * q + 3 * corner[v], ex = x - V[c], ey = y - V[c + 1], ez = z - V[c + 2], l = (len[v] / Aq) * wi, axr = vxr + ex * sr, ayr = vyr + ey * sr, azr = vzr + ez * sr, axi = vxi + ex * si, ayi = vyi + ey * si, azi = vzi + ez * si;
          let cxr = 0, cyr = 0, czr = 0, cxi = 0, cyi = 0, czi = 0; if (!self) { cxr = gyr * ez - gzr * ey; cyr = gzr * ex - gxr * ez; czr = gxr * ey - gyr * ex; cxi = gyi * ez - gzi * ey; cyi = gzi * ex - gxi * ez; czi = gxi * ey - gyi * ex; } // grad G x f; none on a flat triangle itself
          const mxr = ny * czr - nz * cyr, myr = nz * cxr - nx * czr, mzr = nx * cyr - ny * cxr, mxi = ny * czi - nz * cyi, myi = nz * cxi - nx * czi, mzi = nx * cyi - ny * cxi;
          let br, by, bz, bi, bj, bk; if (zs) { const a = mag * 0.25 * k, d = (mag * 0.5) / k; br = a * axr + d * gxr; by = a * ayr + d * gyr; bz = a * azr + d * gzr; bi = a * axi + d * gxi; bj = a * ayi + d * gyi; bk = a * azi + d * gzi; }
          for (let m = p0; m < p1; m++) {
            const h = 9 * p + 3 * corner[m], tx = x - V[h], ty = y - V[h + 1], tz = z - V[h + 2], r = (tx * axr + ty * ayr + tz * azr) * 0.25 * k - sr / k, s = (tx * axi + ty * ayi + tz * azi) * 0.25 * k - si / k, L = l * len[m], at = 2 * (3 * (m - p0) + v - q0);
            acc[at] += L * (-mix * s - mag * 0.25 * (tx * mxr + ty * myr + tz * mzr)); acc[at + 1] += L * (mix * r - mag * 0.25 * (tx * mxi + ty * myi + tz * mzi));
            if (zs) { // j n x (A + grad phi / k^2) from the magnetic equation, and the turning term from the electric one
              const ur = tx * (ny * bz - nz * by) + ty * (nz * br - nx * bz) + tz * (nx * by - ny * br), ui = tx * (ny * bk - nz * bj) + ty * (nz * bi - nx * bk) + tz * (nx * bj - ny * bi);
              ac2[at] += L * (mix * 0.25 * (tx * cxr + ty * cyr + tz * czr) - ui); ac2[at + 1] += L * (mix * 0.25 * (tx * cxi + ty * cyi + tz * czi) + ur);
            }
          }
        }
        if (self) for (let v = q0; v < q1; v++) for (let m = p0; m < p1; m++) { const c = 9 * p + 3 * corner[v], h = 9 * p + 3 * corner[m], f = (Q7[i][3] * 0.125 * len[v] * len[m] * ((x - V[c]) * (x - V[h]) + (y - V[c + 1]) * (y - V[h + 1]) + (z - V[c + 2]) * (z - V[h + 2]))) / Aq, o = 2 * (3 * (m - p0) + v - q0); acc[o] += (mag + mix * zr) * f; acc[o + 1] += mix * zi * f; if (zs && !i) { const d = (0.5 * mix * len[v] * len[m]) / Aq; acc[o] += yr * d; acc[o + 1] += yi * d; } }
      }
      for (let m = p0; m < p1; m++) { const row = who[m]; if (row < lo || row >= hi) continue; const o = 2 * (row - lo) * N; for (let v = q0; v < q1; v++) { const a = o + 2 * who[v], c = 2 * (3 * (m - p0) + v - q0); Z[a] += acc[c]; Z[a + 1] += acc[c + 1]; if (zs) { Z2[a] += ac2[c]; Z2[a + 1] += ac2[c + 1]; } } }
    };
    for (let b; (b = w.next()) * ROWS < N; ) {
      if (S && Atomics.load(S, 0)) break; // stopped: the gate after this says so
      const lo = b * ROWS, hi = Math.min(N, lo + ROWS), size = 2 * (hi - lo) * N; Z.fill(0, 0, size); if (zs) Z2.fill(0, 0, size);
      for (let u = 2 * lo; u < 2 * hi; u++) { const p = tri[u]; if (seen[p] === b) continue; seen[p] = b; const c = m.x.far(geo, p, lo, hi, zp, z2, list); for (let i = 0; i < c; i++) pair(p, near[i], lo, hi); }
      if (zs) m.x.coated(hi - lo, N, ...Gc, zr, zi, yr, yi, zp, z2, wk);
      if (wide) A.set(Z.subarray(0, size), 2 * lo * N); else { m.x.single(zp, sp, size); A.set(m.f32(sp, size), 2 * lo * N); }
      if (S) Atomics.add(S, 6, hi - lo); if (done) Atomics.store(done, b, 1);
    }
  }
  mom.fill = fill;
  /* gram: overlap of the edge functions f with each other, at most 5 a row.  For M = -n x E, at most 13 a row in col2:
     turn = -integral f.(n x f'), bend = integral f.(n x grad div f'), which lives on the edges where div f' steps from one triangle to the next */
  mom.gram = function (g) {
    if (g.gram) return g.gram; const { start, who, corner, len, tri, N } = g.b, { V, N: NN, A } = g.fc, col = new Uint32Array(5 * N).fill(N), gram = new Float64Array(5 * N), col2 = new Uint32Array(13 * N).fill(N), turn = new Float64Array(13 * N), bend = new Float64Array(13 * N);
    const slot = (c, w, m, v) => { let s = w * m; while (c[s] !== N && c[s] !== v) s++; c[s] = v; return s; }, side = new Int32Array(3 * g.fc.n).fill(-1); for (let t = 0; t < g.fc.n; t++) for (let m = start[t]; m < start[t + 1]; m++) { const u = who[m]; side[3 * t + corner[m]] = tri[2 * u] === t ? tri[2 * u + 1] : tri[2 * u]; }
    for (let t = 0; t < g.fc.n; t++) for (let m = start[t]; m < start[t + 1]; m++) {
      const h = 9 * t + 3 * corner[m], n = 3 * t;
      for (let v = start[t]; v < start[t + 1]; v++) {
        let a = 0, b = 0; const c = 9 * t + 3 * corner[v]; for (let i = 0; i < 3; i++) { const o = 3 * (3 * t + i), x = g.X3[o], y = g.X3[o + 1], z = g.X3[o + 2], tx = x - V[h], ty = y - V[h + 1], tz = z - V[h + 2], ex = x - V[c], ey = y - V[c + 1], ez = z - V[c + 2]; a += tx * ex + ty * ey + tz * ez; b += tx * (NN[n + 1] * ez - NN[n + 2] * ey) + ty * (NN[n + 2] * ex - NN[n] * ez) + tz * (NN[n] * ey - NN[n + 1] * ex); }
        const f = (len[m] * len[v]) / (12 * A[t]); gram[slot(col, 5, who[m], who[v])] += a * f; turn[slot(col2, 13, who[m], who[v])] -= b * f;
      }
      const far = (q) => (V[q] - V[h]) ** 2 + (V[q + 1] - V[h + 1]) ** 2 + (V[q + 2] - V[h + 2]) ** 2;
      for (let e = 0; e < 3; e++) { const o = side[3 * t + e]; if (o < 0) continue; const w = ((far(9 * t + 3 * ((e + 2) % 3)) - far(9 * t + 3 * ((e + 1) % 3))) * len[m]) / (8 * A[t]); if (w) for (const [q, s] of [[o, w], [t, -w]]) for (let v = start[q]; v < start[q + 1]; v++) bend[slot(col2, 13, who[m], who[v])] += (s * len[v]) / A[q]; }
    }
    return (g.gram = { col, gram, col2, turn, bend });
  };
  /* the magnetic current that goes with one column of electric current: solve gram m = (z0 turn + z1 bend) j */
  mom.turned = function (g, zs, j) {
    const { col, gram, col2, turn, bend } = mom.gram(g), N = g.b.N, out = new Float64Array(2 * N);
    for (let c = 0; c < 2; c++) {
      const x = new Float64Array(N), r = new Float64Array(N), p = new Float64Array(N + 1), q = new Float64Array(N), id = new Float64Array(N); let rz = 0;
      for (let i = 0; i < N; i++) { let v = 0; for (let s = 5 * i; s < 5 * i + 5; s++) if (col[s] === i) id[i] = 1 / gram[s]; for (let s = 13 * i; s < 13 * i + 13 && col2[s] !== N; s++) { const zr = zs[0][0] * turn[s] + zs[1][0] * bend[s], zi = zs[0][1] * turn[s] + zs[1][1] * bend[s], q = 2 * col2[s]; v += c ? zr * j[q + 1] + zi * j[q] : zr * j[q] - zi * j[q + 1]; } r[i] = v; p[i] = r[i] * id[i]; rz += r[i] * p[i]; }
      for (let it = 0, top = rz; it < 300 && rz > 1e-22 * top; it++) { let pq = 0; for (let i = 0; i < N; i++) { let s = 0; for (let k = 5 * i; k < 5 * i + 5; k++) s += gram[k] * p[col[k]]; q[i] = s; pq += p[i] * s; } const al = rz / pq; let n = 0; for (let i = 0; i < N; i++) { x[i] += al * p[i]; r[i] -= al * q[i]; n += r[i] * r[i] * id[i]; } const be = n / rz; rz = n; for (let i = 0; i < N; i++) p[i] = r[i] * id[i] + be * p[i]; }
      for (let i = 0; i < N; i++) out[2 * i + c] = x[i];
    }
    return out;
  };

  /* ---- LU with row exchanges, in panels: A = P L U, in place.  best: two numbers a worker, then room for the two rows being exchanged ---- */
  const B = 96, WIDE = 240; mom.spare = (size) => 2 * size + 4 * B;
  function factor(A, N, piv, best, w, S) {
    const { rank, size } = w, m = SW.fast.wave(), dbl = A instanceof Float64Array, by = dbl ? 8 : 4, view = dbl ? m.f64 : m.f32, x = Object.fromEntries(['packA', 'packB', 'run', 'elim', 'peak', 'lower'].map((f) => [f, m.x[f + (dbl ? '_d' : '_s')]])), row = 2 * by, first = 2 * size;
    const mine = Math.ceil(N / size) + 2, pP = m.room(row * mine * B), pR = m.room(row * B), pD = m.room(row * B * B), pU = m.room(row * B * WIDE), pL = m.room(row * B * B), pC = m.room(row * B * WIDE), qA = m.room(row * (B + 4) * B), qB = m.room(row * (WIDE + 4) * B), pt = m.room(16);
    const P = view(pP, 2 * mine * B), Rw = view(pR, 2 * B), D = view(pD, 2 * B * B), U = view(pU, 2 * B * WIDE), L = view(pL, 2 * B * B), C = view(pC, 2 * B * WIDE), big = m.f64(pt, 1), one = new A.constructor(2 * WIDE);
    for (let k = 0; k < N; k += B) {
      const e = Math.min(N, k + B), c = e - k, a = k + Math.floor(((N - k) * rank) / size), b = k + Math.floor(((N - k) * (rank + 1)) / size), own = (i) => i >= a && i < b;
      /* the panel: every worker holds its own share of the rows */
      for (let i = a; i < b; i++) P.set(A.subarray(2 * (i * N + k), 2 * (i * N + e)), 2 * (i - a) * c);
      let at = x.peak(pP, b - a, c, pt), top = b > a ? big[0] : -1; best[2 * rank] = top; best[2 * rank + 1] = a + at; w.wait();
      for (let j = k; j < e; j++) {
        let v = -1, p = j; for (let r = 0; r < size; r++) if (best[2 * r] > v) { v = best[2 * r]; p = best[2 * r + 1]; } if (!(v > 0) || v === Infinity) { Atomics.store(S, 4, 1); throw Error('The equations have no single answer. Try another mesh size.'); }
        const line = (i) => P.subarray(2 * (i - a) * c, 2 * (i - a + 1) * c); if (rank === 0) piv[j] = p; if (own(p)) best.set(line(p), first); if (p !== j && own(j)) best.set(line(j), first + 2 * c); w.wait();
        Rw.set(best.subarray(first, first + 2 * c)); if (p !== j) { if (own(p)) line(p).set(best.subarray(first + 2 * c, first + 4 * c)); if (own(j)) line(j).set(Rw.subarray(0, 2 * c)); }
        const s = Math.max(a, j + 1); if (s < b) { at = x.elim(pP + row * (s - a) * c, b - s, c, j - k, pR, pt); best[2 * rank] = big[0]; best[2 * rank + 1] = s + at; } else best[2 * rank] = -1; w.wait();
      }
      for (let i = a; i < b; i++) A.set(P.subarray(2 * (i - a) * c, 2 * (i - a + 1) * c), 2 * (i * N + k)); w.wait();
      /* exchange rows everywhere else, and finish the rows of U beside the panel */
      for (let i = 0; i < c; i++) D.set(A.subarray(2 * ((k + i) * N + k), 2 * ((k + i) * N + e)), 2 * i * c);
      const left = Math.ceil(k / WIDE), right = Math.ceil((N - e) / WIDE), span = (s) => (s < left ? [s * WIDE, Math.min(k, (s + 1) * WIDE)] : [e + (s - left) * WIDE, Math.min(N, e + (s - left + 1) * WIDE)]);
      for (let s; (s = w.next()) < left + right; ) {
        const [c0, c1] = span(s), n = c1 - c0; for (let j = k; j < e; j++) if (piv[j] !== j) { const f = 2 * (j * N + c0), g = 2 * (piv[j] * N + c0); one.set(A.subarray(f, f + 2 * n)); A.copyWithin(f, g, g + 2 * n); A.set(n === WIDE ? one : one.subarray(0, 2 * n), g); }
        if (s >= left) { for (let i = 0; i < c; i++) U.set(A.subarray(2 * ((k + i) * N + c0), 2 * ((k + i) * N + c1)), 2 * i * n); x.lower(pD, c, c, pU, n, n, qA, qB); for (let i = 0; i < c; i++) A.set(U.subarray(2 * i * n, 2 * (i + 1) * n), 2 * ((k + i) * N + c0)); }
      }
      w.wait();
      /* the rest of the matrix, in tiles */
      const tall = 4 * Math.max(3, Math.min(B / 4, Math.ceil((((N - e) / size) * Math.max(1, right)) / 24))), down = Math.ceil((N - e) / tall); let held = -1, lrow = -1;
      for (let s; (s = w.next()) < right * down; ) {
        const q = Math.floor(s / down), c0 = e + q * WIDE, c1 = Math.min(N, c0 + WIDE), n = c1 - c0, r0 = e + (s % down) * tall, r1 = Math.min(N, r0 + tall), h = r1 - r0;
        if (q !== held) { held = q; for (let i = 0; i < c; i++) U.set(A.subarray(2 * ((k + i) * N + c0), 2 * ((k + i) * N + c1)), 2 * i * n); x.packB(pU, n, c, n, qB); }
        if (r0 !== lrow) { lrow = r0; for (let i = 0; i < h; i++) L.set(A.subarray(2 * ((r0 + i) * N + k), 2 * ((r0 + i) * N + e)), 2 * i * c); x.packA(pL, c, h, c, qA); }
        for (let i = 0; i < h; i++) C.set(A.subarray(2 * ((r0 + i) * N + c0), 2 * ((r0 + i) * N + c1)), 2 * i * n); x.run(qA, qB, h, n, c, pC, n); for (let i = 0; i < h; i++) A.set(C.subarray(2 * i * n, 2 * (i + 1) * n), 2 * ((r0 + i) * N + c0));
      }
      w.wait(); if (rank === 0) Atomics.store(S, 6, Math.round(1000 * (1 - ((N - e) / N) ** 3)));
    }
  }
  mom.factor = factor;
  /* L U x = P b, a handful of columns of X (N rows of `sides`) at a time.  take() -> [first, last + 1] or null */
  function back(A, N, X, sides, most, take) {
    const m = SW.fast.wave(), dbl = A instanceof Float64Array, by = dbl ? 8 : 4, view = dbl ? m.f64 : m.f32, f = (n) => m.x[n + (dbl ? '_d' : '_s')], packA = f('packA'), packB = f('packB'), run = f('run'), row = 2 * by, pT = m.room(row * B * N), pX = m.room(row * N * most), qA = m.room(row * (B + 4) * B), qB = m.room(row * (most + 4) * B), T = view(pT, 2 * B * N), Y = view(pX, 2 * N * most);
    for (let r; (r = take()); ) {
      const [c0, c1] = r, n = c1 - c0; for (let i = 0; i < N; i++) for (let c = 0, o = 2 * i * n, a = 2 * (i * sides + c0); c < 2 * n; c++) Y[o + c] = X[a + c];
      const part = (i0, i1, k0, k1, off) => { const h = i1 - i0, ld = off[1]; for (let k = k0; k < k1; k += B) { const w = Math.min(B, k1 - k); packA(pT + row * (k - off[0]), ld, h, w, qA); packB(pX + row * k * n, n, w, n, qB); run(qA, qB, h, n, w, pX + row * i0 * n, n); } };
      for (let i0 = 0; i0 < N; i0 += B) { const i1 = Math.min(N, i0 + B), ld = i1; for (let i = i0; i < i1; i++) T.set(A.subarray(2 * i * N, 2 * (i * N + i1)), 2 * (i - i0) * ld); part(i0, i1, 0, i0, [0, ld]); f('lower')(pT + row * i0, ld, i1 - i0, pX + row * i0 * n, n, n, qA, qB); }
      for (let i0 = B * Math.floor((N - 1) / B); i0 >= 0; i0 -= B) { const i1 = Math.min(N, i0 + B), ld = N - i0; for (let i = i0; i < i1; i++) T.set(A.subarray(2 * (i * N + i0), 2 * (i + 1) * N), 2 * (i - i0) * ld); part(i0, i1, i1, N, [i0, ld]); f('upper')(pT, ld, i1 - i0, pX + row * i0 * n, n, n, qA, qB); }
      for (let i = 0; i < N; i++) for (let c = 0, o = 2 * i * n, a = 2 * (i * sides + c0); c < 2 * n; c++) X[a + c] = Y[o + c];
    }
  }

  mom.back = back;

  /* ---- waves in and out ----   out[2u] = integral of f.p e^{jk r.x}; with `mag`, mixed with the magnetic side f.(n x h) */
  function wave(g, k, r, p, mix, put) {
    const { fc, X3 } = g, { start, who, corner, len } = g.b, V = fc.V, NN = fc.N, mag = 1 - mix, h = [p[1] * r[2] - p[2] * r[1], p[2] * r[0] - p[0] * r[2], p[0] * r[1] - p[1] * r[0]]; // h = -r x p = p x r
    for (let t = 0; t < fc.n; t++) {
      const a = start[t], b = start[t + 1]; if (a === b) continue; let ex = mix * p[0], ey = mix * p[1], ez = mix * p[2]; if (mag) { const nx = NN[3 * t], ny = NN[3 * t + 1], nz = NN[3 * t + 2]; ex += mag * (ny * h[2] - nz * h[1]); ey += mag * (nz * h[0] - nx * h[2]); ez += mag * (nx * h[1] - ny * h[0]); }
      for (let i = 0; i < 3; i++) { const o = 3 * (3 * t + i), x = X3[o], y = X3[o + 1], z = X3[o + 2], f = k * (x * r[0] + y * r[1] + z * r[2]), c = Math.cos(f) / 6, s = Math.sin(f) / 6; for (let v = a; v < b; v++) { const q = 9 * t + 3 * corner[v], d = ((x - V[q]) * ex + (y - V[q + 1]) * ey + (z - V[q + 2]) * ez) * len[v]; put(who[v], d * c, d * s, t); } }
    }
  }
  mom.wave = wave;

  /* everything each worker works out for itself from the mesh; small next to the matrix */
  mom.ready = function (m, closed) {
    const fc = SW.shapes.facets(m), n = fc.n, cen = new Float64Array(3 * n), rad = new Float64Array(n);
    for (let t = 0; t < n; t++) { for (let c = 0; c < 3; c++) cen[3 * t + c] = (fc.V[9 * t + c] + fc.V[9 * t + 3 + c] + fc.V[9 * t + 6 + c]) / 3; for (let c = 0; c < 9; c += 3) rad[t] = Math.max(rad[t], Math.hypot(fc.V[9 * t + c] - cen[3 * t], fc.V[9 * t + c + 1] - cen[3 * t + 1], fc.V[9 * t + c + 2] - cen[3 * t + 2])); }
    return { fc, closed, b: mom.basis(m), X3: points(fc, Q3), X7: points(fc, Q7), cen, rad };
  };
  /* shared arrays for one solve.  sides = two per direction the wave comes from */
  mom.room = function (N, sides, size, asks) {
    const S = size > 1 ? SharedArrayBuffer : ArrayBuffer, F = mom.wide(N) ? Float64Array : Float32Array; let A; try { A = new F(new S(2 * N * N * F.BYTES_PER_ELEMENT)); } catch (e) { throw Error(`There isn’t enough free memory for ${N.toLocaleString('en')} unknowns (${(mom.bytes(N, sides, mom.wide(N)) / 1e9).toFixed(1)} GB).`); }
    return { A, X: new Float64Array(new S(16 * N * sides)), piv: new Int32Array(new S(4 * N)), best: new Float64Array(new S(8 * mom.spare(size))), out: new Float64Array(new S(32 * (asks || 0))), size };
  };
  /* One frequency.  job: { k, tx: [{r,V,H}], asks: [[which tx, receiver]], room, S, layers }.  Leaves the currents in room.X, H then V for every direction,
     and four echo areas per ask in room.out: HH VV HV VH, first letter received.
     job.part, for when the graphics card does the middle: 1 fills the matrix and the waves and stops, 3 starts from finished currents, 2 skips the filling */
  mom.run = function (g, job, rank) {
    const { k, tx, room, S } = job, { A, X, piv, best, size } = room, N = g.b.N, sides = 2 * tx.length, w = team(S, rank, size), mix = g.closed ? mom.mix : 1, zs = mom.skin(g, job);
    const say = (n, total) => { if (rank === 0) { Atomics.store(S, 6, 0); Atomics.store(S, 7, total); Atomics.store(S, 8, n); } w.wait(); };
    try {
      if (job.part !== 3) {
        if (job.part !== 2) { say(1, N); fill(g, S, k, A, w, zs, room.done); w.wait(); }
        for (let i; (i = w.next()) < tx.length; ) [tx[i].H, tx[i].V].forEach((p, q) => { const c = 2 * (2 * i + q), n = 2 * sides; for (let u = 0; u < N; u++) X[u * n + c] = X[u * n + c + 1] = 0; wave(g, k, tx[i].r, p, mix, (u, re, im) => { X[u * n + c] += re; X[u * n + c + 1] += im; }); }); w.wait(); if (job.part === 1) return;
        say(2, 1000); factor(A, N, piv, best, w, S); w.wait(); say(3, tx.length);
        if (rank === 0) for (let i = 0; i < N; i++) if (piv[i] !== i) { const n = 2 * sides, a = i * n, b = piv[i] * n; for (let c = 0; c < n; c++) { const t = X[a + c]; X[a + c] = X[b + c]; X[b + c] = t; } } w.wait();
        const each = 4 * Math.max(1, Math.min(12, Math.ceil(sides / size / 4))); back(A, N, X, sides, each, () => { const b = w.next() * each; if (b >= sides) return null; if (b) Atomics.add(S, 6, each >> 1); return [b, Math.min(sides, b + each)]; }); w.wait();
      }
      const asks = job.asks || []; for (let i; (i = w.next()) < asks.length; ) { const F = mom.far(g, job, asks[i][0], asks[i][1]); ['HH', 'VV', 'HV', 'VH'].forEach((q, c) => (room.out[4 * i + c] = 4 * PI * (F[q][0] ** 2 + F[q][1] ** 2))); } w.wait();
    } catch (e) { if (e.message !== 'stopped') { Atomics.store(S, 4, 1); Atomics.notify(S, 2); } throw e; }
  };
  /* the coating as the solver wants it, [z0, z1 / k^2], or null for bare metal */
  mom.skin = (g, job) => { if (!SW.coat.on(job.layers)) return null; if (!g.closed) throw Error('Full-wave can only coat solid shapes. Use rays for a coated thin sheet.'); const a = SW.coat.z(job.layers, job.k, 1)[1], b = SW.coat.z(job.layers, job.k, 1e-6)[1], q = 1 / (job.k * job.k); return [a, [(b[0] - a[0]) * q, (b[1] - a[1]) * q]]; };
  /* far field for direction i of the transmitter and receiver rx -> { HH, VV, HV, VH } as [re, im], first letter = received */
  mom.far = function (g, job, i, rx) {
    const { k, room, tx } = job, X = room.X, N = g.b.N, n = 4 * tx.length, zs = mom.skin(g, job), out = {}, f = k / (4 * PI);
    const col = (q) => { const c = new Float64Array(2 * N); for (let u = 0; u < N; u++) { c[2 * u] = X[u * n + 4 * i + 2 * q]; c[2 * u + 1] = X[u * n + 4 * i + 2 * q + 1]; } return c; };
    if (!g.held || g.held.X !== X || g.held.i !== i || g.held.k !== k) { const J = [col(0), col(1)]; g.held = { X, i, k, J, M: zs && J.map((j) => mom.turned(g, zs, j)) }; } const { J, M } = g.held;
    for (const l of 'HV') { const p = rx[l], s = [0, 0, 0, 0], add = (Q) => (u, re, im) => { for (let q = 0; q < 2; q++) { const a = Q[q][2 * u], b = Q[q][2 * u + 1]; s[2 * q] += a * re - b * im; s[2 * q + 1] += a * im + b * re; } }; wave(g, k, rx.r, p, 1, add(J)); if (M) wave(g, k, rx.r, SW.cross(rx.r, p), 1, add(M)); out[l + 'H'] = [f * s[1], -f * s[0]]; out[l + 'V'] = [f * s[3], -f * s[2]]; }
    return out;
  };
  /* each triangle's share of the echo for one direction, for the map.  cur: that direction's column of currents, re im */
  mom.shares = function (g, k, rx, cur, note, layers) {
    const f = k / (4 * PI), n = g.fc.n, re = new Float64Array(n), im = new Float64Array(n), zs = mom.skin(g, { k, layers }), add = (c) => (u, a, b, t) => { re[t] += c[2 * u] * a - c[2 * u + 1] * b; im[t] += c[2 * u] * b + c[2 * u + 1] * a; }; wave(g, k, rx.r, rx.p, 1, add(cur)); if (zs) wave(g, k, rx.r, SW.cross(rx.r, rx.p), 1, add(mom.turned(g, zs, cur)));
    for (let t = 0; t < n; t++) note(f * im[t], -f * re[t], g.cen[3 * t], g.cen[3 * t + 1], g.cen[3 * t + 2]);
  };
  /* rough seconds for one frequency: filling grows as N^2 and solving as N^3.  Measured with 22 threads, scaled by thread count */
  mom.seconds = (N, threads, coated) => ((5.5e-12 * N ** 3 + (coated ? 3e-8 : 1.6e-8) * N ** 2) * 22) / Math.max(1, threads) + 0.2;
  /* alone, on one thread: the simplest way in, used by tests.  -> [[HH, VV, HV, VH] in m^2 for every direction, seen from the transmitter] */
  mom.alone = function (m, closed, f, tx, layers) {
    const g = mom.ready(m, closed), job = { k: (2 * PI * f) / SW.c0, tx, room: mom.room(g.b.N, 2 * tx.length, 1), S: new Int32Array(16), layers }; mom.run(g, job, 0); return tx.map((t, i) => { const F = mom.far(g, job, i, t); return ['HH', 'VV', 'HV', 'VH'].map((q) => 4 * PI * (F[q][0] ** 2 + F[q][1] ** 2)); });
  };
})();
