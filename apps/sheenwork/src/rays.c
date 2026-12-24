/* Sheenwork ray kernels: the tree walk, lit triangles in closed form, and bouncing ray tubes. The same steps as ray.solve in js/solve.js, which stays as the
   readable version, draws the map and checks this one. Edges are few and stay there. No libc, no allocator: js/solve.js lays out memory. */
#include "trig.h"
#undef EX
#define EX __attribute__((visibility("default")))
#define PI 3.14159265358979323846
typedef struct { double lo[3], hi[3]; } Box;
typedef struct { const double *V, *N, *A; u32 n; const Box *box; const int *node; const u32 *order; const double *X; double size; u32 closed, dent; } Shape;
/* one receiver at one wavenumber; T: reflection table of the coating, 0 for metal */
typedef struct { double k, s[3], eH[3], eV[3], w[3], c[4][3], r[8]; const double *T; u32 pad; } Job;
typedef struct { double ki[3], H[3], V[3], hH[3], hV[3], eps, small, big, du, dv, lo[2], back, u[3], v[3]; u32 jobs, nu, nv, bounces, steps; double rays; } Set;
static double hit;
static inline double dot(const double *a, const double *b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
static inline void cross(const double *a, const double *b, double *o) { double x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0]; o[0] = x; o[1] = y; o[2] = z; }
static inline double root(double x) { return __builtin_sqrt(x); }
static inline double mag(double x) { return __builtin_fabs(x); }

static int trace(const Shape *S, const double *o, const double *d, double near, int any) {
  u32 stack[128], sp = 0; double best = __builtin_inf(); int who = -1; stack[sp++] = 0; const double ix = 1 / d[0], iy = 1 / d[1], iz = 1 / d[2];
  const V2 oxy = wasm_f64x2_make(o[0], o[1]), ixy = wasm_f64x2_make(ix, iy); const int flat = d[0] == 0 || d[1] == 0 || d[2] == 0;
  while (sp) {
    u32 q = stack[--sp]; const Box *b = &S->box[q]; double lo, hi;
    if (!flat) { V2 a = M2(B2(L2(b->lo), oxy), ixy), c = M2(B2(L2(b->hi), oxy), ixy), l = wasm_f64x2_pmin(a, c), h = wasm_f64x2_pmax(a, c); double za = (b->lo[2] - o[2]) * iz, zb = (b->hi[2] - o[2]) * iz, zl = za < zb ? za : zb, zh = za < zb ? zb : za, l0 = wasm_f64x2_extract_lane(l, 0), l1 = wasm_f64x2_extract_lane(l, 1), h0 = wasm_f64x2_extract_lane(h, 0), h1 = wasm_f64x2_extract_lane(h, 1); lo = l0 > l1 ? l0 : l1; if (zl > lo) lo = zl; hi = h0 < h1 ? h0 : h1; if (zh < hi) hi = zh; }
    else { lo = -__builtin_inf(); hi = __builtin_inf(); int out = 0; for (u32 c = 0; c < 3; c++) { if (d[c] == 0) { if (o[c] < b->lo[c] || o[c] > b->hi[c]) out = 1; continue; } double i = 1 / d[c], x = (b->lo[c] - o[c]) * i, y = (b->hi[c] - o[c]) * i; if (x > y) { double t = x; x = y; y = t; } if (x > lo) lo = x; if (y < hi) hi = y; } if (out) continue; }
    if (hi < near || lo > hi * (hi > 0 ? 1.0000001 : 1) + 1e-300 || lo > best) continue;
    if (S->node[2 * q + 1] < 0) { stack[sp++] = S->node[2 * q]; stack[sp++] = q + 1; continue; }
    for (u32 i = S->node[2 * q], e = i + S->node[2 * q + 1]; i < e; i++) {
      const double *X = S->X + 9 * i, *u = X + 3, *v = X + 6; double p[3], s[3] = { o[0] - X[0], o[1] - X[1], o[2] - X[2] }, r[3]; cross(d, v, p); double det = dot(u, p); if (det > -1e-300 && det < 1e-300) continue;
      double f = 1 / det, a = f * dot(s, p); if (a < -1e-9 || a > 1 + 1e-9) continue; cross(s, u, r); double c = f * dot(d, r); if (c < -1e-9 || a + c > 1 + 1e-9) continue;
      double t = f * dot(v, r); if (t > near && t < best) { best = t; who = (int)S->order[i]; if (any) { hit = t; return who; } }
    }
  }
  hit = best; return who;
}

/* mean of exp(jt) over a triangle whose corner phases are x, y, z */
static inline void mean(double x, double y, double z, double *o) {
  double t; if (x > y) { t = x; x = y; y = t; } if (y > z) { t = y; y = z; z = t; } if (x > y) { t = x; x = y; y = t; } double w = z - x; V2 s, c;
  if (w < 0.02) { double m = (x + y + z) / 3, v = ((x - m) * (x - m) + (y - m) * (y - m) + (z - m) * (z - m)) / 24; sincos2(D2(m), &s, &c); o[0] = (1 - v) * wasm_f64x2_extract_lane(c, 0); o[1] = (1 - v) * wasm_f64x2_extract_lane(s, 0); return; }
  double p = (y - x) / 2, q = (z - y) / 2; V2 pq = wasm_f64x2_make(p, q); sincos2(pq, &s, &c); double sp = p < 1e-4 ? 1 - p * p / 6 : wasm_f64x2_extract_lane(s, 0) / p, sq = q < 1e-4 ? 1 - q * q / 6 : wasm_f64x2_extract_lane(s, 1) / q;
  sincos2(wasm_f64x2_make((x + y) / 2, (y + z) / 2), &s, &c); double re = sq * wasm_f64x2_extract_lane(c, 1) - sp * wasm_f64x2_extract_lane(c, 0), im = sq * wasm_f64x2_extract_lane(s, 1) - sp * wasm_f64x2_extract_lane(s, 0); o[0] = 2 * im / w; o[1] = -2 * re / w;
}
static inline void look(const double *T, u32 steps, double c, double *o) { double x = (c > 1 ? 1 : c) * steps; u32 i = (u32)x; if (i >= steps) i = steps - 1; double f = x - i; for (u32 q = 0; q < 4; q++) o[q] = T[4 * i + q] * (1 - f) + T[4 * i + 4 + q] * f; }
/* directions on a surface hit along D: s across the plane of incidence, t = n x s along it */
static inline double frame(const double *D, const double *n, double *s, double *t) { cross(D, n, s); double l = root(dot(s, s)); if (l < 1e-9) { double a[3] = { 0, 0, 0 }; a[mag(n[0]) < 0.6 ? 0 : 1] = 1; cross(a, n, s); l = root(dot(s, s)); } s[0] /= l; s[1] /= l; s[2] /= l; cross(n, s, t); return -dot(D, n); }

static const Shape *S; static Set *Q; static Job *G; static double rays;
static int seen(double x, double y, double z, const double *n) { double o[3] = { x + Q->eps * n[0], y + Q->eps * n[1], z + Q->eps * n[2] }, d[3] = { -Q->ki[0], -Q->ki[1], -Q->ki[2] }; return trace(S, o, d, Q->eps, 1) < 0; }
static inline void aim(const Job *j, const double *s, const double *t, double cs, double a, double b, const double *e, double *P) { /* e.J + (r x e).M, split into the four (1 -+ R) parts */
  double q[3]; cross(j->s, e, q); P[0] = cs * a * dot(e, s); P[1] = b * dot(e, t); P[2] = -a * dot(q, t); P[3] = cs * b * dot(q, s); }
static inline void mix(const double *P, const double *R, double *w) { w[0] = 0.5 * (P[0] * (1 - R[0]) + P[1] * (1 + R[2]) + P[2] * (1 + R[0]) + P[3] * (1 - R[2])); w[1] = 0.5 * (-P[0] * R[1] + P[1] * R[3] + P[2] * R[1] - P[3] * R[3]); }
static void add(const double *n, const double *q, double area) {
  double s[3], t[3], cs = 0, aH = 0, bH = 0, aV = 0, bV = 0; if (G->T) { cs = frame(Q->ki, n, s, t); aH = dot(Q->H, s); bH = dot(Q->hH, s); aV = dot(Q->V, s); bV = dot(Q->hV, s); }
  for (u32 i = 0; i < Q->jobs; i++) {
    Job *j = &G[i]; double m[2]; mean(dot(j->w, q), dot(j->w, q + 3), dot(j->w, q + 6), m); double f = j->k / (2 * PI) * area, re = f * m[1], im = -f * m[0];
    if (!j->T) for (u32 p = 0; p < 4; p++) { double g = dot(n, j->c[p]); j->r[2 * p] += g * re; j->r[2 * p + 1] += g * im; }
    else { double R[4], P[4], w[2]; look(j->T, Q->steps, cs, R); for (u32 p = 0; p < 4; p++) { int rv = p == 1 || p == 3, tv = p == 1 || p == 2; aim(j, s, t, cs, tv ? aV : aH, tv ? bV : bH, rv ? j->eV : j->eH, P); mix(P, R, w); j->r[2 * p] += w[0] * re - w[1] * im; j->r[2 * p + 1] += w[0] * im + w[1] * re; } }
  }
}
static double gap(const double *a, const double *b) { double x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2]; return root(x * x + y * y + z * z); }
static void cut(const double *n, const double *q, double area) {
  if (!S->dent) { add(n, q, area); return; }
  double ab = gap(q, q + 3), bc = gap(q + 3, q + 6), ca = gap(q + 6, q), side = ab > bc ? ab : bc; if (ca > side) side = ca;
#define AT(a, b, c) seen(a * q[0] + b * q[3] + c * q[6], a * q[1] + b * q[4] + c * q[7], a * q[2] + b * q[5] + c * q[8], n)
  if (side < Q->small) { rays++; if (AT(1. / 3, 1. / 3, 1. / 3)) add(n, q, area); return; }
  rays += 4; int sum = AT(0.98, 0.01, 0.01) + AT(0.01, 0.98, 0.01) + AT(0.01, 0.01, 0.98) + AT(1. / 3, 1. / 3, 1. / 3); if (sum == 0 && side <= Q->big) return; if (side <= Q->big && sum == 4) { add(n, q, area); return; }
  double h[9], o[9]; for (u32 c = 0; c < 3; c++) { h[c] = (q[c] + q[3 + c]) / 2; h[3 + c] = (q[3 + c] + q[6 + c]) / 2; h[6 + c] = (q[6 + c] + q[c]) / 2; } const double *A = q, *B = q + 3, *C = q + 6, *AB = h, *BC = h + 3, *CA = h + 6;
#define PUT(x, y, z, f) { for (u32 c = 0; c < 3; c++) { o[c] = x[c]; o[3 + c] = y[c]; o[6 + c] = z[c]; } cut(n, o, area * f); }
  double least = ab < bc ? ab : bc; if (ca < least) least = ca;
  if (least < 0.4 * side) { if (ab == side) { PUT(A, AB, C, 0.5) PUT(AB, B, C, 0.5) } else if (bc == side) { PUT(A, B, BC, 0.5) PUT(A, BC, C, 0.5) } else { PUT(A, B, CA, 0.5) PUT(CA, B, C, 0.5) } return; }
  PUT(A, AB, CA, 0.25) PUT(AB, B, BC, 0.25) PUT(CA, BC, C, 0.25) PUT(AB, BC, CA, 0.25)
}
EX void light(const Shape *shape, Set *set, Job *jobs) {
  S = shape; Q = set; G = jobs; rays = 0;
  for (u32 t = 0; t < S->n; t++) { const double *m = S->N + 3 * t; double d = dot(m, Q->ki); if (mag(d) < 1e-12 || (S->closed && d > 0)) continue; double f = d > 0 ? -1 : 1, n[3] = { f * m[0], f * m[1], f * m[2] }; cut(n, S->V + 9 * t, S->A[t]); }
  Q->rays = rays;
}
static inline void mirror(double *x, const double *n) { double s = 2 * dot(x, n); x[0] -= s * n[0]; x[1] -= s * n[1]; x[2] -= s * n[2]; }
/* field: for coatings, room for each job's magnetic field in the tube, both polarisations, re and im: 12 numbers a job */
EX void bounce(const Shape *shape, Set *set, Job *jobs, double *field) {
  S = shape; Q = set; G = jobs; rays = 0; const double eps = Q->eps; const int coat = G->T != 0;
  for (u32 iu = 0; iu < Q->nu; iu++) for (u32 iv = 0; iv < Q->nv; iv++) {
    double a = Q->lo[0] + (iu + 0.5) * Q->du, b = Q->lo[1] + (iv + 0.5) * Q->dv, x[3], D[3], H1[3], H2[3], U[3], W[3], path = Q->back; for (u32 c = 0; c < 3; c++) { x[c] = a * Q->u[c] + b * Q->v[c] + Q->back * Q->ki[c]; D[c] = Q->ki[c]; H1[c] = Q->hH[c]; H2[c] = Q->hV[c]; U[c] = Q->u[c] * Q->du; W[c] = Q->v[c] * Q->dv; }
    for (u32 hop = 1; hop <= Q->bounces; hop++) {
      int t = trace(S, x, D, eps, 0); rays++; if (t < 0) break; double far = hit; for (u32 c = 0; c < 3; c++) x[c] += far * D[c]; path += far;
      double n[3] = { S->N[3 * t], S->N[3 * t + 1], S->N[3 * t + 2] }, dn = dot(D, n); if (dn > 0) { if (S->closed) break; n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; dn = -dn; } if (dn > -1e-6) break;
      double sd[3], td[3], cs = 0; if (coat) { cs = frame(D, n, sd, td); if (hop == 1) for (u32 i = 0; i < Q->jobs; i++) for (u32 c = 0; c < 3; c++) { double *f = field + 12 * i; f[c] = H1[c]; f[3 + c] = 0; f[6 + c] = H2[c]; f[9 + c] = 0; } }
      double nD[3] = { D[0], D[1], D[2] }; mirror(nD, n);
      if (hop > 1) {
        double area = Q->du * Q->dv / -dn, su = dot(U, n) / dn, sw = dot(W, n) / dn;
        for (u32 i = 0; i < Q->jobs; i++) {
          Job *g = &G[i]; const double *s = g->s, k = g->k; if (dot(s, n) > 1e-9) { double o[3] = { x[0] + eps * n[0], x[1] + eps * n[1], x[2] + eps * n[2] }; rays++; if (trace(S, o, s, eps, 1) >= 0) continue; }
          double q[3] = { k * (s[0] - D[0]), k * (s[1] - D[1]), k * (s[2] - D[2]) }, qd = dot(q, D), pa = (dot(q, U) - su * qd) / 2, pb = (dot(q, W) - sw * qd) / 2; V2 sn, co; sincos2(wasm_f64x2_make(pa, pb), &sn, &co);
          double sa = mag(pa) < 1e-4 ? 1 : wasm_f64x2_extract_lane(sn, 0) / pa, sb = mag(pb) < 1e-4 ? 1 : wasm_f64x2_extract_lane(sn, 1) / pb, ph = k * (dot(s, x) - path); sincos2(D2(ph), &sn, &co); double f = k / (2 * PI) * area * sa * sb, re = f * wasm_f64x2_extract_lane(sn, 0), im = -f * wasm_f64x2_extract_lane(co, 0);
          if (!coat) { double aH[3], aV[3]; cross(n, H1, aH); cross(n, H2, aV); double w[4] = { dot(g->eH, aH), dot(g->eV, aV), dot(g->eH, aV), dot(g->eV, aH) }; for (u32 p = 0; p < 4; p++) { g->r[2 * p] += w[p] * re; g->r[2 * p + 1] += w[p] * im; } }
          else { double R[4]; look(g->T, Q->steps, cs, R); double sE[3]; cross(D, sd, sE); /* E.s = (H x D).s = H.(D x s) */
            for (u32 p = 0; p < 4; p++) { int rv = p == 1 || p == 3, tv = p == 1 || p == 2; const double *h = field + 12 * i + (tv ? 6 : 0); double P[4], w[2], v[2]; aim(g, sd, td, cs, dot(h, sE), dot(h, sd), rv ? g->eV : g->eH, P); mix(P, R, w); aim(g, sd, td, cs, dot(h + 3, sE), dot(h + 3, sd), rv ? g->eV : g->eH, P); mix(P, R, v); double wr = w[0] - v[1], wi = w[1] + v[0]; g->r[2 * p] += wr * re - wi * im; g->r[2 * p + 1] += wr * im + wi * re; } }
        }
      }
      if (hop == Q->bounces) break;
      if (coat) { double sE[3], sR[3]; cross(D, sd, sE); cross(nD, sd, sR); for (u32 i = 0; i < Q->jobs; i++) { double R[4]; look(G[i].T, Q->steps, cs, R); for (u32 p = 0; p < 2; p++) { double *h = field + 12 * i + 6 * p, ar = dot(h, sE), ai = dot(h + 3, sE), br = dot(h, sd), bi = dot(h + 3, sd), er = ar * R[0] - ai * R[1], ei = ar * R[1] + ai * R[0], hr = br * R[2] - bi * R[3], hi = br * R[3] + bi * R[2]; for (u32 c = 0; c < 3; c++) { h[c] = er * sR[c] + hr * sd[c]; h[3 + c] = ei * sR[c] + hi * sd[c]; } } } }
      else { mirror(H1, n); mirror(H2, n); }
      for (u32 c = 0; c < 3; c++) D[c] = nD[c]; mirror(U, n); mirror(W, n); for (u32 c = 0; c < 3; c++) x[c] += eps * n[c];
    }
  }
  Q->rays = rays;
}
EX u32 sizes(u32 which) { return which == 0 ? sizeof(Shape) : which == 1 ? sizeof(Set) : sizeof(Job); }
