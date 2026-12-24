/* Sheenwork full-wave kernels: filling the matrix far from the diagonal, coatings, and the pieces of a dense complex LU.
   js/mom.js lays out memory, copies tiles of the big matrix in and out, and keeps the threads in step. No libc, no allocator.
   Tiles are copied because the matrix may be larger than the 4 GB a WebAssembly memory can hold. */
#include "trig.h"
#undef EX
#define EX __attribute__((visibility("default")))

#define R float
#define W 4
#define F(n) n##_s
#define V v128_t
#define LD(p) wasm_v128_load(p)
#define ST(p, v) wasm_v128_store(p, v)
#define SPL wasm_f32x4_splat
#define LDS(p) wasm_v128_load32_splat(p)
#define ADD wasm_f32x4_add
#define SUB wasm_f32x4_sub
#define MUL wasm_f32x4_mul
#define MADD(a, b, c) wasm_f32x4_relaxed_madd(a, b, c)
#define NMADD(a, b, c) wasm_f32x4_relaxed_nmadd(a, b, c)
#define LOW(r, i) wasm_i32x4_shuffle(r, i, 0, 4, 1, 5)
#define HIGH(r, i) wasm_i32x4_shuffle(r, i, 2, 6, 3, 7)
#define SWAP(v) wasm_i32x4_shuffle(v, v, 1, 0, 3, 2)
#define SIGN wasm_f32x4_const(-1, 1, -1, 1)
#include "lu.h"
#undef R
#undef W
#undef F
#undef SPL
#undef LDS
#undef ADD
#undef SUB
#undef MUL
#undef MADD
#undef NMADD
#undef LOW
#undef HIGH
#undef SWAP
#undef SIGN
#define R double
#define W 2
#define F(n) n##_d
#define SPL wasm_f64x2_splat
#define LDS(p) wasm_v128_load64_splat(p)
#define ADD wasm_f64x2_add
#define SUB wasm_f64x2_sub
#define MUL wasm_f64x2_mul
#define MADD(a, b, c) wasm_f64x2_relaxed_madd(a, b, c)
#define NMADD(a, b, c) wasm_f64x2_relaxed_nmadd(a, b, c)
#define LOW(r, i) wasm_i64x2_shuffle(r, i, 0, 2)
#define HIGH(r, i) wasm_i64x2_shuffle(r, i, 1, 3)
#define SWAP(v) wasm_i64x2_shuffle(v, v, 1, 0)
#define SIGN wasm_f64x2_const(-1, 1)
#include "lu.h"

/* ---- the matrix, pairs of triangles that are far apart: three points on each, as in mom.js ---- */
typedef struct { u32 n, N; const double *V, *nn, *cen, *rad, *px, *py, *pz, *len; const u32 *start, *who, *corner; double k, mix, mag; u32 coat; } Geo;
#define BT 64
static double gx3[3 * BT], gy3[3 * BT], gz3[3 * BT]; static V2 G[3 * BT + 1], H[3 * BT + 1], acc[BT][9], ac2[BT][9]; static unsigned char skip[BT];
#define J(v) M2(wasm_i64x2_shuffle(v, v, 1, 0), wasm_f64x2_const(-1, 1)) /* times j */
/* rows lo..hi of triangle p against every triangle.  Z, Z2: those rows, for electric and (coated) magnetic currents.  Triangles too close are listed in near; returns how many */
EX u32 far(const Geo *g, u32 p, u32 lo, u32 hi, double *Z, double *Z2, u32 *near) {
  const double *c = g->cen, k = g->k, mix = g->mix, mag = g->mag, nx = g->nn[3 * p], ny = g->nn[3 * p + 1], nz = g->nn[3 * p + 2], ik = 1 / k; const u32 p0 = g->start[p], p1 = g->start[p + 1], coat = g->coat; u32 found = 0;
  for (u32 b = 0; b < g->n; b += BT) {
    u32 e = b + BT < g->n ? BT : g->n - b, used = 0;
    for (u32 q = 0; q < e; q++) { u32 t = b + q; double dx = c[3 * p] - c[3 * t], dy = c[3 * p + 1] - c[3 * t + 1], dz = c[3 * p + 2] - c[3 * t + 2], s = g->rad[p] + g->rad[t]; skip[q] = 1; if (g->start[t] == g->start[t + 1]) continue; if (dx * dx + dy * dy + dz * dz < 4 * s * s) near[found++] = t; else { skip[q] = 0; used++; } }
    if (!used) continue; for (u32 q = 0; q < e; q++) for (u32 a = 0; a < 9; a++) { acc[q][a] = D2(0); if (coat) ac2[q][a] = D2(0); }
    for (u32 i = 0; i < 3; i++) {
      const double x = g->px[3 * p + i], y = g->py[3 * p + i], z = g->pz[3 * p + i]; V2 vx = D2(x), vy = D2(y), vz = D2(z), vk = D2(k);
      for (u32 a = 0; a < 3 * e; a += 2) {
        V2 rx = B2(L2(g->px + 3 * b + a), vx), ry = B2(L2(g->py + 3 * b + a), vy), rz = B2(L2(g->pz + 3 * b + a), vz), r2 = A2(A2(M2(rx, rx), M2(ry, ry)), M2(rz, rz)), ir = wasm_f64x2_div(D2(1), wasm_f64x2_sqrt(r2)), i2 = M2(ir, ir), kr = M2(vk, M2(r2, ir)), s, co; sincos2(kr, &s, &co);
        V2 gr = M2(co, ir), gi = wasm_f64x2_neg(M2(s, ir)), hr = M2(B2(gr, M2(kr, gi)), i2), hi2 = M2(A2(gi, M2(kr, gr)), i2);
        G[a] = wasm_i64x2_shuffle(gr, gi, 0, 2); G[a + 1] = wasm_i64x2_shuffle(gr, gi, 1, 3); H[a] = wasm_i64x2_shuffle(hr, hi2, 0, 2); H[a + 1] = wasm_i64x2_shuffle(hr, hi2, 1, 3);
        double o[2]; S2(o, rx); gx3[a] = o[0]; if (a + 1 < 3 * BT) gx3[a + 1] = o[1]; S2(o, ry); gy3[a] = o[0]; if (a + 1 < 3 * BT) gy3[a + 1] = o[1]; S2(o, rz); gz3[a] = o[0]; if (a + 1 < 3 * BT) gz3[a + 1] = o[1];
      }
      double T[9]; u32 nt = p1 - p0; for (u32 m = 0; m < nt; m++) { const double *h = g->V + 9 * p + 3 * g->corner[p0 + m]; T[3 * m] = x - h[0]; T[3 * m + 1] = y - h[1]; T[3 * m + 2] = z - h[2]; }
      for (u32 q = 0; q < e; q++) {
        if (skip[q]) continue; const u32 t = b + q, a = 3 * q; V2 s = A2(A2(G[a], G[a + 1]), G[a + 2]);
#define SUM(P, r) A2(A2(M2(P[a], D2(r[a])), M2(P[a + 1], D2(r[a + 1]))), M2(P[a + 2], D2(r[a + 2])))
        V2 wx = SUM(G, gx3), wy = SUM(G, gy3), wz = SUM(G, gz3), hx = D2(0), hy = hx, hz = hx; if (mag != 0 || coat) { hx = SUM(H, gx3); hy = SUM(H, gy3); hz = SUM(H, gz3); }
        const u32 q0 = g->start[t], q1 = g->start[t + 1]; V2 c0 = M2(J(s), D2(-mix * ik)), jk4 = D2(mix * 0.25 * k);
        for (u32 v = q0; v < q1; v++) {
          const double *w = g->V + 9 * t + 3 * g->corner[v]; V2 ex = D2(x - w[0]), ey = D2(y - w[1]), ez = D2(z - w[2]), l = D2(g->len[v]);
          V2 ax = A2(wx, M2(ex, s)), ay = A2(wy, M2(ey, s)), az = A2(wz, M2(ez, s)), ux = M2(J(ax), jk4), uy = M2(J(ay), jk4), uz = M2(J(az), jk4), cx, cy, cz;
          if (mag != 0 || coat) { cx = B2(M2(hy, ez), M2(hz, ey)); cy = B2(M2(hz, ex), M2(hx, ez)); cz = B2(M2(hx, ey), M2(hy, ex)); }
          if (mag != 0) { V2 f = D2(-0.25 * mag); ux = A2(ux, M2(f, B2(M2(D2(ny), cz), M2(D2(nz), cy)))); uy = A2(uy, M2(f, B2(M2(D2(nz), cx), M2(D2(nx), cz)))); uz = A2(uz, M2(f, B2(M2(D2(nx), cy), M2(D2(ny), cx)))); }
          for (u32 m = 0; m < nt; m++) { V2 *o = &acc[q][3 * m + v - q0]; *o = A2(*o, M2(l, A2(c0, A2(A2(M2(D2(T[3 * m]), ux), M2(D2(T[3 * m + 1]), uy)), M2(D2(T[3 * m + 2]), uz))))); }
          if (coat) { /* the same edge carrying magnetic current */
            V2 f = D2(mag * 0.25 * k), d = D2(mag * 0.5 * ik), bx = J(A2(M2(f, ax), M2(d, hx))), by = J(A2(M2(f, ay), M2(d, hy))), bz = J(A2(M2(f, az), M2(d, hz))), qm = D2(0.25 * mix);
            V2 mx = A2(M2(qm, cx), B2(M2(D2(ny), bz), M2(D2(nz), by))), my = A2(M2(qm, cy), B2(M2(D2(nz), bx), M2(D2(nx), bz))), mz = A2(M2(qm, cz), B2(M2(D2(nx), by), M2(D2(ny), bx)));
            for (u32 m = 0; m < nt; m++) { V2 *o = &ac2[q][3 * m + v - q0]; *o = A2(*o, M2(l, A2(A2(M2(D2(T[3 * m]), mx), M2(D2(T[3 * m + 1]), my)), M2(D2(T[3 * m + 2]), mz)))); }
          }
        }
      }
    }
    const double f = 1 / (36 * 3.14159265358979323846);
    for (u32 m = p0; m < p1; m++) { u32 row = g->who[m]; if (row < lo || row >= hi) continue; V2 l = D2(f * g->len[m]); double *z = Z + 2 * (unsigned long)(row - lo) * g->N, *z2 = Z2 + 2 * (unsigned long)(row - lo) * g->N;
      for (u32 q = 0; q < e; q++) { if (skip[q]) continue; u32 t = b + q, q0 = g->start[t], q1 = g->start[t + 1]; for (u32 v = q0; v < q1; v++) { double *o = z + 2 * g->who[v]; S2(o, A2(L2(o), M2(l, acc[q][3 * (m - p0) + v - q0]))); if (coat) { o = z2 + 2 * g->who[v]; S2(o, A2(L2(o), M2(l, ac2[q][3 * (m - p0) + v - q0]))); } } } }
  }
  return found;
}
/* ---- coatings: magnetic current is the electric one turned a quarter and scaled by the surface impedance, fitted back onto the same edge functions.
   gram: 5 entries a row, neighbours in col (N where empty).  turn, bend: 13 a row, in col2.  For every row z += (a G^-1) (z0 turn + z1 bend), with G^-1 by conjugate gradients */
EX u32 coated(u32 rows, u32 N, const u32 *col, const double *gram, const u32 *col2, const double *turn, const double *bend, double zr, double zi, double yr, double yi, double *Z, const double *Z2, V2 *w) {
  V2 *x = w, *r = w + N + 1, *p = r + N + 1, *q = p + N + 1; double *id = (double *)(q + N + 1); u32 worst = 0; V2 f = D2(zr), fj = D2(zi), h = D2(yr), hj = D2(yi);
  for (u32 i = 0; i < N; i++) for (u32 s = 0; s < 5; s++) if (col[5 * i + s] == i) id[i] = 1 / gram[5 * i + s];
#define DOT(a, b) (wasm_f64x2_extract_lane(M2(a, b), 0) + wasm_f64x2_extract_lane(M2(a, b), 1))
  for (u32 y = 0; y < rows; y++) {
    const double *a = Z2 + 2 * (unsigned long)y * N; double rz = 0, top; for (u32 i = 0; i < N; i++) { r[i] = L2(a + 2 * i); x[i] = D2(0); p[i] = M2(r[i], D2(id[i])); rz += DOT(r[i], p[i]); } top = rz; p[N] = D2(0); u32 it = 0;
    for (; it < 200 && rz > 1e-18 * top; it++) {
      double pq = 0; for (u32 i = 0; i < N; i++) { const u32 *c = col + 5 * i; const double *g = gram + 5 * i; V2 s = A2(A2(A2(M2(D2(g[0]), p[c[0]]), M2(D2(g[1]), p[c[1]])), A2(M2(D2(g[2]), p[c[2]]), M2(D2(g[3]), p[c[3]]))), M2(D2(g[4]), p[c[4]])); q[i] = s; pq += DOT(p[i], s); }
      double al = rz / pq, n = 0; V2 va = D2(al); for (u32 i = 0; i < N; i++) { x[i] = A2(x[i], M2(va, p[i])); r[i] = B2(r[i], M2(va, q[i])); V2 z = M2(r[i], D2(id[i])); q[i] = z; n += DOT(r[i], z); }
      V2 be = D2(n / rz); rz = n; for (u32 i = 0; i < N; i++) p[i] = A2(q[i], M2(be, p[i]));
    }
    if (it > worst) worst = it; double *z = Z + 2 * (unsigned long)y * N;
    for (u32 i = 0; i < N; i++) { V2 xj = J(x[i]), v = A2(M2(f, x[i]), M2(fj, xj)), u = A2(M2(h, x[i]), M2(hj, xj)); for (u32 s = 13 * i; s < 13 * i + 13; s++) { u32 c = col2[s]; if (c == N) break; S2(z + 2 * c, A2(L2(z + 2 * c), A2(M2(D2(turn[s]), v), M2(D2(bend[s]), u)))); } }
  }
  return worst;
}
EX void single(const double *a, float *o, unsigned long n) { for (unsigned long i = 0; i < n; i++) o[i] = (float)a[i]; }
