/* the arithmetic of elem.h, compiled once per instruction set: ELEM names the table it makes */
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include "elem.h"
namespace cw {
namespace {
/* four numbers, one from each of four elements */
#if (defined(CW_P4_BY_HAND) || defined(_MSC_VER)) && defined(__AVX2__) && !defined(__clang__)
/* the Microsoft compiler has no vector type of its own, and left to itself does the four one by one */
#include <immintrin.h>
struct P4 { __m256d v; double &operator[](int i) { return reinterpret_cast<double *>(&v)[i]; } double operator[](int i) const { return reinterpret_cast<const double *>(&v)[i]; } };
inline P4 all(double d) { P4 r; r.v = _mm256_set1_pd(d); return r; }
#define CW_OP(o, f) inline P4 operator o(const P4 &a, const P4 &b) { P4 r; r.v = f(a.v, b.v); return r; } inline P4 operator o(double a, const P4 &b) { return all(a) o b; } inline P4 operator o(const P4 &a, double b) { return a o all(b); }
CW_OP(+, _mm256_add_pd) CW_OP(-, _mm256_sub_pd) CW_OP(*, _mm256_mul_pd) CW_OP(/, _mm256_div_pd)
#undef CW_OP
inline P4 operator-(const P4 &a) { P4 r; r.v = _mm256_xor_pd(a.v, _mm256_set1_pd(-0.0)); return r; }
inline P4 &operator+=(P4 &a, const P4 &b) { a = a + b; return a; }
inline P4 &operator-=(P4 &a, const P4 &b) { a = a - b; return a; }
inline P4 &operator*=(P4 &a, const P4 &b) { a = a * b; return a; }
#elif defined(__GNUC__) || defined(__clang__)
#if !defined(__clang__)
#pragma GCC diagnostic ignored "-Wpsabi"  /* how such a value is passed to a function changes with the instruction set; these never leave the file */
#endif
typedef double P4 __attribute__((vector_size(32)));
inline P4 all(double d) { return P4{d, d, d, d}; }
#else
struct alignas(32) P4 { double v[4]; double &operator[](int i) { return v[i]; } double operator[](int i) const { return v[i]; } };
inline P4 all(double d) { P4 r; for (int i = 0; i < 4; i++) r.v[i] = d; return r; }
#define CW_OP(o) inline P4 operator o(const P4 &a, const P4 &b) { P4 r; for (int i = 0; i < 4; i++) r.v[i] = a.v[i] o b.v[i]; return r; } inline P4 operator o(double a, const P4 &b) { return all(a) o b; } inline P4 operator o(const P4 &a, double b) { return a o all(b); }
CW_OP(+) CW_OP(-) CW_OP(*) CW_OP(/)
#undef CW_OP
inline P4 operator-(const P4 &a) { return 0.0 - a; }
inline P4 &operator+=(P4 &a, const P4 &b) { a = a + b; return a; }
inline P4 &operator-=(P4 &a, const P4 &b) { a = a - b; return a; }
inline P4 &operator*=(P4 &a, const P4 &b) { a = a * b; return a; }
#endif
inline P4 root(P4 a) { for (int i = 0; i < 4; i++) a[i] = std::sqrt(a[i]); return a; }

enum { MAXG = 27, MAXN = 24, MAXU = 69 };
struct Work {
  P4 xe[60], G[3 * MAXG * MAXN], GW[3 * MAXG * MAXN], W[MAXG], G2[3 * MAXG * MAXN], W2[MAXG], PH[4 * MAXG], PM[16], PV[4 * 3 * MAXN], KK[MAXU * MAXU], J[9], u[MAXU], y[60], VC[4], EP[6 * MAXG], SG[6 * MAXG];
};
/* plain integers. Not std::vector: its functions would be shared with the rest of the engine, and the linker might keep the AVX2 version of them */
struct List { Buf b; int *p = nullptr; explicit List(i64 n) { p = reinterpret_cast<int *>(b.need((size_t)(n / 2 + 1))); } int &operator[](i64 i) { return p[i]; } };
i64 firstAt(const int *a, i64 n, i64 v) { i64 lo = 0, hi = n; while (lo < hi) { const i64 m = (lo + hi) >> 1; if (a[m] < v) lo = m + 1; else hi = m; } return lo; }
Work *work() { thread_local Buf b; return reinterpret_cast<Work *>(b.need(sizeof(Work) / 8)); }

/* inverse of dx/dxi at one point of a table into J; returns the determinant */
inline P4 jac3(const P4 *xe, const double *dN, int n, P4 *J) {
  P4 a = all(0), b = a, c = a, d = a, e = a, f = a, g = a, h = a, i = a;
  for (int k = 0; k < n; k++) { const P4 x = xe[3 * k], y = xe[3 * k + 1], z = xe[3 * k + 2]; const double r = dN[3 * k], s = dN[3 * k + 1], t = dN[3 * k + 2]; a += r * x; b += r * y; c += r * z; d += s * x; e += s * y; f += s * z; g += t * x; h += t * y; i += t * z; }
  const P4 A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C, v = 1.0 / det;
  J[0] = A * v; J[1] = (c * h - b * i) * v; J[2] = (b * f - c * e) * v;
  J[3] = B * v; J[4] = (a * i - c * g) * v; J[5] = (c * d - a * f) * v;
  J[6] = C * v; J[7] = (b * g - a * h) * v; J[8] = (a * e - b * d) * v;
  return det;
}
inline int badLane(P4 det) { for (int l = 0; l < 4; l++) if (!(det[l] > 0)) return l; return -1; }
/* gradients at all points of a rule: G[(a*ng + g)*3 + i]. Returns -1 or the lane of a folded element */
int grad3(const P4 *xe, const Table &tb, const Table *centre, int n, P4 *out, P4 *w, P4 *J) {
  const int ng = tb.n;
  for (int g = 0; g < ng; g++) {
    const double *dN = tb.dN + 3 * g * n; const P4 det = jac3(xe, dN, n, J); const int bad = badLane(det); if (bad >= 0) return bad;
    w[g] = tb.w[g] * det; const P4 a = J[0], b = J[1], c = J[2], d = J[3], e = J[4], f = J[5], p = J[6], h = J[7], i = J[8]; P4 *o = out + 3 * g;
    for (int k = 0; k < n; k++, o += 3 * ng) { const double r = dN[3 * k], s = dN[3 * k + 1], t = dN[3 * k + 2]; o[0] = a * r + b * s + c * t; o[1] = d * r + e * s + f * t; o[2] = p * r + h * s + i * t; }
  }
  if (!centre) return -1;
  /* incompatible modes 1-r2, 1-s2, 1-t2, with the centre Jacobian so that a constant stress does no work on them */
  const P4 j0 = jac3(xe, centre->dN, n, J); const int bad = badLane(j0); if (bad >= 0) return bad;
  for (int g = 0; g < ng; g++) { const P4 f = (-2.0 * j0 * tb.w[g]) / w[g]; for (int k = 0; k < 3; k++) { P4 *o = out + 3 * ((n + k) * ng + g); const P4 v = f * tb.p[3 * g + k]; o[0] = v * J[k]; o[1] = v * J[3 + k]; o[2] = v * J[6 + k]; } }
  return -1;
}
/* makes volume and mean gradients of a distorted 20-node brick exact, see fix20 in js/elements.js */
int fix20(const Elem &E, Work &S) {
  static const int F[3][4] = {{0, 1, 2, 3}, {4, 5, 6, 7}, {0, 1, 5, 4}}, ED[12][2] = {{0, 1}, {1, 2}, {2, 3}, {3, 0}, {4, 5}, {5, 6}, {6, 7}, {7, 4}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};
  bool need[4]; int any = 0; const P4 *xe = S.xe;
  for (int l = 0; l < 4; l++) {
    double skew = 0, size = 0;
    for (int i = 0; i < 3; i++) {
      for (const auto &f : F) skew = std::max(skew, std::fabs(xe[3 * f[0] + i][l] - xe[3 * f[1] + i][l] + xe[3 * f[2] + i][l] - xe[3 * f[3] + i][l]));
      for (int e = 0; e < 12; e++) skew = std::max(skew, std::fabs(xe[3 * ED[e][0] + i][l] + xe[3 * ED[e][1] + i][l] - 2 * xe[24 + 3 * e + i][l]));
      size = std::max(size, std::fabs(xe[18 + i][l] - xe[i][l]));
    }
    need[l] = !(skew < 1e-10 * size); any += need[l];
  }
  if (!any) return -1;
  const int ng = E.k.n, bad = grad3(xe, E.full, nullptr, 20, S.G2, S.W2, S.J); if (bad >= 0) return bad; /* only an element that is badly bent fails here; the careful code decides */
  P4 v = all(0), v14 = all(0); for (int g = 0; g < 27; g++) v += S.W2[g]; for (int g = 0; g < ng; g++) v14 += S.W[g];
  P4 f = v / v14; for (int l = 0; l < 4; l++) if (!need[l]) f[l] = 1;
  for (int g = 0; g < ng; g++) S.W[g] *= f;
  for (int a = 0; a < 20; a++) for (int i = 0; i < 3; i++) {
    P4 s = all(0), m = all(0); for (int g = 0; g < 27; g++) s += S.W2[g] * S.G2[81 * a + i + 3 * g];
    P4 *q = S.G + 3 * a * ng + i; for (int g = 0; g < ng; g++) m += S.W[g] * q[3 * g];
    s = (s - m) / v; for (int l = 0; l < 4; l++) if (!need[l]) s[l] = 0; for (int g = 0; g < ng; g++) q[3 * g] += s;
  }
  return -1;
}
/* averaged volume change: orthonormal polynomials at the points (PH) and one row of unknowns for each (PV) */
void volAt(const double *p, int np, int g, int ng, Work &S) { for (int i = 0; i < np; i++) { P4 s = all(i ? p[i - 1] : 1.0); for (int k = 0; k < i; k++) s -= S.PM[4 * i + k] * S.PH[k * ng + g]; S.PH[i * ng + g] = s / S.PM[4 * i + i]; } }
void volBasis(const Table &tb, int np, Work &S) {
  P4 *PM = S.PM; for (int i = 0; i < 16; i++) PM[i] = all(0);
  for (int g = 0; g < tb.n; g++) for (int i = 0; i < np; i++) { const double a = i ? tb.p[3 * g + i - 1] : 1; for (int j = 0; j <= i; j++) PM[4 * i + j] += S.W[g] * a * (j ? tb.p[3 * g + j - 1] : 1.0); }
  for (int i = 0; i < np; i++) for (int j = 0; j <= i; j++) { P4 s = PM[4 * i + j]; for (int k = 0; k < j; k++) s -= PM[4 * i + k] * PM[4 * j + k]; PM[4 * i + j] = i == j ? root(s) : s / PM[4 * j + j]; }
  for (int g = 0; g < tb.n; g++) volAt(tb.p + 3 * g, np, g, tb.n, S);
}
void volRows(int n, int ng, int np, Work &S) {
  for (int k = 0; k < np; k++) for (int a = 0; a < n; a++) { P4 x = all(0), y = x, z = x; const P4 *q = S.G + 3 * a * ng; for (int g = 0; g < ng; g++, q += 3) { const P4 f = S.PH[k * ng + g] * S.W[g]; x += f * q[0]; y += f * q[1]; z += f * q[2]; } P4 *d = S.PV + 3 * MAXN * k + 3 * a; d[0] = x; d[1] = y; d[2] = z; }
}
/* lower triangle of the stiffness into KK, rows of 3n */
void stiff(const Elem &E, int n, Work &S) {
  const double *D = E.D; double d00 = D[0], d01 = D[1], d02 = D[2], d11 = D[7], d12 = D[8], d22 = D[14], bulk = 0; const double gxy = D[21], gyz = D[28], gxz = D[35];
  if (E.vol) { const double g = ((1 - E.keep) * 2 * gxy) / 3; bulk = d01 + g; d00 = d11 = d22 = 2 * gxy - g; d01 = d02 = d12 = -g; } /* shape-changing part per point, volume part averaged */
  const int ng = E.k.n, s3 = 3 * ng, m = 3 * n; P4 *K = S.KK;
  for (int a = 0; a < n; a++) for (int g = 0; g < ng; g++) { const P4 w = S.W[g]; const P4 *p = S.G + a * s3 + 3 * g; P4 *q = S.GW + a * s3 + 3 * g; q[0] = w * p[0]; q[1] = w * p[1]; q[2] = w * p[2]; }
  for (int a = 0; a < n; a++) for (int b = 0; b <= a; b++) {
    P4 s00 = all(0), s01 = s00, s02 = s00, s10 = s00, s11 = s00, s12 = s00, s20 = s00, s21 = s00, s22 = s00; const P4 *p = S.GW + a * s3, *q = S.G + b * s3;
    for (int g = 0; g < ng; g++, p += 3, q += 3) { const P4 x = p[0], y = p[1], z = p[2], u = q[0], v = q[1], w = q[2]; s00 += x * u; s01 += x * v; s02 += x * w; s10 += y * u; s11 += y * v; s12 += y * w; s20 += z * u; s21 += z * v; s22 += z * w; }
    P4 *i = K + 3 * a * m + 3 * b, *j = i + m, *k = j + m;
    i[0] = d00 * s00 + gxy * s11 + gxz * s22; i[1] = d01 * s01 + gxy * s10; i[2] = d02 * s02 + gxz * s20;
    j[0] = d01 * s10 + gxy * s01; j[1] = d11 * s11 + gxy * s00 + gyz * s22; j[2] = d12 * s12 + gyz * s21;
    k[0] = d02 * s20 + gxz * s02; k[1] = d12 * s21 + gyz * s12; k[2] = d22 * s22 + gxz * s00 + gyz * s11;
  }
  if (E.vol) { volRows(n, ng, E.vol, S); for (int k = 0; k < E.vol; k++) { const P4 *o = S.PV + 3 * MAXN * k; for (int i = 0; i < m; i++) { const P4 f = bulk * o[i]; P4 *r = K + i * m; for (int j = 0; j <= i; j++) r[j] += f * o[j]; } } }
}
/* eliminate the last na unknowns of an N-square lower triangle; the rows left behind serve recover() */
void condense(P4 *K, int N, int na) {
  for (int p = N - 1; p >= N - na; p--) { const P4 *rp = K + p * N; const P4 d = 1.0 / rp[p]; for (int i = 0; i < p; i++) { const P4 l = rp[i] * d; P4 *ri = K + i * N; for (int j = 0; j <= i; j++) ri[j] -= l * rp[j]; } }
}
/* everything up to the stiffness of four elements with their modes. Returns -1 or the lane of a folded one */
int setup(const Elem &E, Work &S, bool build) {
  int bad = grad3(S.xe, E.k, E.im ? &E.c : nullptr, E.npe, S.G, S.W, S.J); if (bad < 0 && E.brick20) bad = fix20(E, S); if (bad >= 0) return bad;
  if (E.vol) volBasis(E.k, E.vol, S);
  if (build) stiff(E, E.npe + E.im, S);
  return -1;
}
/* scalar mass at the nodes into the lower triangle of KK, then spread over the three directions, rows of 3n */
int mass(const Elem &E, bool lumped, Work &S) {
  const Table &tb = E.m; const int n = tb.n ? E.npe : 0, m = 3 * n; P4 M[MAXN * MAXN]; P4 V = all(0); const double f = E.rho;
  for (int i = 0; i < n * n; i++) M[i] = all(0);
  for (int g = 0; g < tb.n; g++) {
    const double *dN = tb.dN + 3 * g * n; P4 a = all(0), b = a, c = a, d = a, e = a, ff = a, i = a, h = a, j = a;
    for (int k = 0; k < n; k++) { const P4 x = S.xe[3 * k], y = S.xe[3 * k + 1], z = S.xe[3 * k + 2]; const double r = dN[3 * k], s = dN[3 * k + 1], t = dN[3 * k + 2]; a += r * x; b += r * y; c += r * z; d += s * x; e += s * y; ff += s * z; i += t * x; h += t * y; j += t * z; }
    const P4 w = (a * (e * j - ff * h) + b * (ff * i - d * j) + c * (d * h - e * i)) * tb.w[g]; V += w; const double *N = tb.N + g * n;
    for (int p = 0; p < n; p++) { const P4 z = w * f * N[p]; for (int q = 0; q <= p; q++) M[p * n + q] += z * N[q]; }
  }
  V *= all(f);
  if (lumped) { P4 t = all(0); for (int a = 0; a < n; a++) t += M[a * n + a]; for (int a = 0; a < n; a++) for (int b = 0; b <= a; b++) M[a * n + b] = a == b ? (M[a * n + a] * V) / t : all(0); }
  for (int a = 0; a < n; a++) for (int i = 0; i < 3; i++) { P4 *r = S.KK + (3 * a + i) * m; for (int b = 0; b <= a; b++) for (int k = 0; k < 3; k++) if (3 * b + k <= 3 * a + i) r[3 * b + k] = k == i ? M[a * n + b] : all(0); }
  return -1;
}
}  // namespace
}  // namespace cw
#include "elem_shell.h"
#include "elem_nl.h"
namespace cw {
namespace {
/* corners of four elements, starting at e; past the end the last one is repeated */
inline void load(const double *X, const int *conn, int n, i64 e, i64 ne, P4 *xe) { for (int l = 0; l < 4; l++) { const int *c = conn + std::min(e + l, ne - 1) * n; for (int i = 0; i < n; i++) { const double *q = X + 3 * (i64)c[i]; xe[3 * i][l] = q[0]; xe[3 * i + 1][l] = q[1]; xe[3 * i + 2][l] = q[2]; } } }
/* the finished matrix of four elements: lower triangle in KK, *N = length of its rows */
int matrix(const Elem &E, int kind, Work &S, int *N) {
  if (E.nd == 6) { *N = 6 * E.npe; return kind == STIFF ? shellK(E, S) : shellM(E, kind == LUMPED, S); }
  if (kind != STIFF) { *N = 3 * E.npe; return mass(E, kind == LUMPED, S); }
  *N = 3 * (E.npe + E.im); const int bad = setup(E, S, true); if (bad < 0 && E.im) condense(S.KK, *N, 3 * E.im); return bad;
}

const int CHUNK = 32; /* elements worked on in one go */
/* Matrices of a batch are made first, side by side, each with its equations in rising order. Then every thread adds the columns it owns, taking the elements in
   their order, so an entry is the same sum on any number of threads. A batch is taken from all over the block, which gives each owner about the same to do. */
struct Batches {
  const int m; const i64 ne, tri, nc, nb, room; const int *ptr, *idx; Buf vals; List eqs, cnt, lo, hi, cut; double *val; int P;
  static i64 many(i64 nc, i64 tri) { const i64 per = std::max<i64>(4, ((i64)24 << 20) / (tri * 8 * CHUNK)); return (nc + per - 1) / per; }
  Batches(int m_, i64 ne_, const int *ptr_, const int *idx_, i64 n) : m(m_), ne(ne_), tri((i64)m_ * (m_ + 1) / 2), nc((ne_ + CHUNK - 1) / CHUNK), nb(many((ne_ + CHUNK - 1) / CHUNK, (i64)m_ * (m_ + 1) / 2)), room((nc + nb - 1) / nb), ptr(ptr_), idx(idx_), eqs(room * CHUNK * m_), cnt(room * CHUNK), lo(room), hi(room), cut(2 * threads() + 1) {
    val = ptr ? vals.need((size_t)(room * CHUNK * tri)) : nullptr; P = threads() < 2 ? 1 : 2 * threads(); if (ptr) for (int p = 0; p <= P; p++) cut[p] = (int)(p == P ? n : p ? firstAt(ptr, n, (i64)ptr[n] * p / P) : 0);
  }
  i64 size(i64 b) const { return (nc - b + nb - 1) / nb; }
  /* element `at` of the batch: its equations in rising order; o = their places in the element. Returns how many */
  int sort(i64 at, const int *eq, int *o) { int k = 0, *s = &eqs[at * m]; for (int i = 0; i < m; i++) if (eq[i] >= 0) { int z = k++; while (z > 0 && eq[o[z - 1]] > eq[i]) { o[z] = o[z - 1]; z--; } o[z] = i; } for (int i = 0; i < k; i++) s[i] = eq[o[i]]; return cnt[at] = k; }
  /* K: lower triangle, rows of N, every step-th number */
  void keep(i64 at, const int *o, const double *K, int N, int step, double f) { const int k = cnt[at]; double *v = val + at * tri; for (int c = 0; c < k; c++) { const int j = o[c]; for (int r = c; r < k; r++) { const int i = o[r]; *v++ = f * K[step * (i > j ? i * N + j : j * N + i)]; } } }
  /* adds what was kept to the matrix a. false: an element does not fit the pattern */
  bool collect(i64 b, double *a) {
    std::atomic<bool> lost{false}; const i64 have = size(b);
    par(P, [&](i64 p) {
      const int ca = cut[p], z = cut[p + 1]; if (ca >= z) return;
      for (i64 q = 0; q < have; q++) {
        if (hi[q] < ca || lo[q] >= z) continue;
        const int nq = (int)std::min<i64>(CHUNK, ne - (b + q * nb) * CHUNK);
        for (int e = 0; e < nq; e++) {
          const i64 at = q * CHUNK + e; const int k = cnt[at], *s = &eqs[at * m]; const double *v = val + at * tri; if (!k || s[k - 1] < ca || s[0] >= z) continue;
          for (int c = 0; c < k && s[c] < z; v += k - c, c++) {
            const int j = s[c]; if (j < ca) continue;
            int t = ptr[j]; const int end = ptr[j + 1];
            if (c > 0 && s[c - 1] == j) { const double *w = v; for (int r = c - 1; r >= 0 && s[r] == j; r--) { w -= k - r; a[t] += w[c - r]; } } /* same equation twice in one element */
            for (int r = c; r < k; r++) {
              const int i = s[r];
              if (idx[t] != i) {
                if (t + 1 < end && idx[t + 1] == i) t++;
                else { int step = 4, h = t + 4; while (h < end && idx[h] < i) { t = h; step <<= 1; h += step; } int l = t; if (h >= end) h = end - 1; while (l < h) { const int y = (l + h) >> 1; if (idx[y] < i) l = y + 1; else h = y; } t = l; if (idx[t] != i) { lost = true; return; } }
              }
              a[t] += v[r - c];
            }
          }
        }
      }
    });
    return !lost;
  }
};
i64 add(const AddJob &J) {
  const Elem &E = *J.E; const int m = E.nd * E.npe; if (J.ne <= 0) return -1;
  Batches B(m, J.ne, J.ptr, J.idx, J.n); std::atomic<i64> folded{-1}; std::atomic<bool> dry{false};
  for (i64 b = 0; b < B.nb; b++) {
    par(B.size(b), [&](i64 q) {
      Work *S; try { S = work(); } catch (...) { dry = true; return; }
      const i64 e0 = (b + q * B.nb) * CHUNK, e1 = std::min(e0 + CHUNK, J.ne); int mn = 2147483647, mx = -1;
      for (i64 e = e0; e < e1; e += 4) {
        const int L = (int)std::min<i64>(4, e1 - e); bool used = false; int order[4][3 * 20]; const i64 at = q * CHUNK + e - e0;
        for (int l = 0; l < L; l++) { const int k = B.sort(at + l, J.eq + (e + l) * m, order[l]); if (k) { used = true; mn = std::min(mn, B.eqs[(at + l) * m]); mx = std::max(mx, B.eqs[(at + l) * m + k - 1]); } }
        if (!used) continue;
        load(J.X, J.conn, E.npe, e, e1, S->xe); int N; const int bad = matrix(E, J.kind, *S, &N); if (bad >= 0) { folded = std::min(e + bad, e1 - 1); return; }
        for (int l = 0; l < L; l++) B.keep(at + l, order[l], reinterpret_cast<const double *>(S->KK) + l, N, 4, J.f * (J.scale ? J.scale[e + l] : 1.0));
      }
      B.lo[q] = mn; B.hi[q] = mx;
    });
    if (dry) throw std::bad_alloc();
    if (folded >= 0) return folded;
    if (!B.collect(b, J.a)) return -2;
  }
  return -1;
}
/* out += the numbers of every element, m each, taken in the order of the elements; each owner looks after a part of the unknowns. lo, hi: the unknowns a chunk touches */
void sumUp(const double *fe, const int *dofs, int m, i64 ne, i64 first, i64 stride, i64 have, List &lo, List &hi, double *out, i64 nf) {
  const int P = threads();
  par(P, [&](i64 p) {
    const i64 a = nf * p / P, z = nf * (p + 1) / P;
    for (i64 q = 0; q < have; q++) { if (hi[q] < a || lo[q] >= z) continue; const i64 e0 = (first + q * stride) * CHUNK, c = std::min<i64>(CHUNK, ne - e0) * m; const int *d = dofs + e0 * m; const double *f = fe + q * CHUNK * m; for (i64 k = 0; k < c; k++) if (d[k] >= a && d[k] < z) out[d[k]] += f[k]; }
  });
}
/* forces of every element first, then summed by the owners of the unknowns */
i64 mul(const MulJob &J) {
  const Elem &E = *J.E; const int m = E.nd * E.npe; const i64 nc = (J.ne + CHUNK - 1) / CHUNK;
  if (J.ne <= 0) return -1;
  std::atomic<i64> folded{-1}; std::atomic<bool> dry{false}; Buf fb; double *fe = fb.need((size_t)(J.ne * m)); List lo(nc), hi(nc);
  par(nc, [&](i64 q) {
    Work *S; try { S = work(); } catch (...) { dry = true; return; }
    const i64 e0 = q * CHUNK, e1 = std::min(e0 + CHUNK, J.ne); int mn = 2147483647, mx = -1;
    for (i64 e = e0; e < e1; e += 4) {
      const int L = (int)std::min<i64>(4, e1 - e); bool any = false; const int *d = J.dofs + e * m;
      for (int l = 0; l < 4; l++) for (int i = 0; i < m; i++) { const double v = l < L ? J.v[d[l * m + i]] : 0; S->u[i][l] = v; if (v != 0) any = true; }
      for (int i = 0; i < L * m; i++) { mn = std::min(mn, d[i]); mx = std::max(mx, d[i]); }
      if (!any) { std::memset(fe + e * m, 0, (size_t)(L * m) * 8); continue; }
      load(J.X, J.conn, E.npe, e, e1, S->xe); int N; const int bad = matrix(E, J.kind, *S, &N); if (bad >= 0) { folded = std::min(e + bad, e1 - 1); return; }
      for (int i = 0; i < m; i++) { const P4 *r = S->KK + i * N; const P4 ui = S->u[i]; P4 s = r[i] * ui; for (int j = 0; j < i; j++) { s += r[j] * S->u[j]; S->y[j] += r[j] * ui; } S->y[i] = s; }
      for (int l = 0; l < L; l++) for (int i = 0; i < m; i++) fe[(e + l) * m + i] = S->y[i][l];
    }
    lo[q] = mn; hi[q] = mx;
  });
  if (dry) throw std::bad_alloc();
  if (folded >= 0) return folded;
  sumUp(fe, J.dofs, m, J.ne, 0, 1, nc, lo, hi, J.out, J.nf);
  return -1;
}
/* the linear law at the sampling points, taken to the nodes: linPoints and toNodes in js/elements.js without heat */
i64 stress(const StressJob &J) {
  const Elem &E = *J.E; const int n = E.npe, ng = E.s.n; const i64 nc = (J.ne + CHUNK - 1) / CHUNK;
  if (J.ne <= 0) return -1;
  std::atomic<i64> folded{-1}; std::atomic<bool> dry{false}; const double *D = E.D; const bool same = E.s.dN == E.k.dN; const double pull = E.vol ? (1 - (E.keep * 2 * D[21]) / (D[0] + D[1] + D[2])) / 3 : 0;
  par(nc, [&](i64 q) {
    Work *Sp; try { Sp = work(); } catch (...) { dry = true; return; }
    Work &S = *Sp; const i64 e0 = q * CHUNK, e1 = std::min(e0 + CHUNK, J.ne);
    for (i64 e = e0; e < e1; e += 4) {
      const int L = (int)std::min<i64>(4, e1 - e); load(J.X, J.conn, n, e, e1, S.xe); int bad = setup(E, S, E.im > 0); const int nn = n + E.im, N = 3 * nn;
      if (bad < 0 && !same) bad = grad3(S.xe, E.s, nullptr, n, S.G2, S.W2, S.J);
      if (bad >= 0) { folded = std::min(e + bad, e1 - 1); return; }
      for (int l = 0; l < 4; l++) { const int *c = J.conn + std::min(e + l, e1 - 1) * n; for (int i = 0; i < n; i++) for (int k = 0; k < 3; k++) S.u[3 * i + k][l] = J.u[3 * (i64)c[i] + k]; }
      if (E.im) { condense(S.KK, N, 3 * E.im); for (int p = 3 * n; p < N; p++) { P4 s = all(0); const P4 *r = S.KK + p * N; for (int j = 0; j < p; j++) s -= r[j] * S.u[j]; S.u[p] = s / r[p]; } }
      else if (E.vol) volRows(nn, E.k.n, E.vol, S);
      for (int k = 0; k < E.vol; k++) { P4 s = all(0); for (int i = 0; i < N; i++) s += S.PV[3 * MAXN * k + i] * S.u[i]; S.VC[k] = s; }
      const P4 *H = same ? S.G : S.G2; const int na = same ? nn : n;
      for (int g = 0; g < ng; g++) {
        P4 xx = all(0), yy = xx, zz = xx, xy = xx, yz = xx, xz = xx;
        for (int a = 0; a < na; a++) { const P4 *p = H + 3 * (a * ng + g); const P4 x = p[0], y = p[1], z = p[2], u = S.u[3 * a], v = S.u[3 * a + 1], w = S.u[3 * a + 2]; xx += x * u; yy += y * v; zz += z * w; xy += y * u + x * v; yz += z * v + y * w; xz += z * u + x * w; }
        if (E.vol) { volAt(E.s.p + 3 * g, E.vol, g, ng, S); P4 t = all(0); for (int k = 0; k < E.vol; k++) t += S.PH[k * ng + g] * S.VC[k]; t = (t - xx - yy - zz) * pull; xx += t; yy += t; zz += t; }
        P4 *o = S.EP + 6 * g, *s = S.SG + 6 * g; o[0] = xx; o[1] = yy; o[2] = zz; o[3] = xy; o[4] = yz; o[5] = xz;
        s[0] = D[0] * xx + D[1] * yy + D[2] * zz; s[1] = D[6] * xx + D[7] * yy + D[8] * zz; s[2] = D[12] * xx + D[13] * yy + D[14] * zz; s[3] = D[21] * xy; s[4] = D[28] * yz; s[5] = D[35] * xz;
      }
      for (int w = 0; w < 2; w++) {
        if (w && !J.ef && !J.ed) break;
        const P4 *v = w ? S.EP : S.SG; float *f = w ? J.ef : J.sf; double *d = w ? J.ed : J.sd;
        for (int a = 0; a < n; a++) for (int i = 0; i < 6; i++) { P4 s = all(0); for (int g = 0; g < ng; g++) s += E.fit[a * ng + g] * v[6 * g + i]; const i64 at = 6 * (e * n + a) + i; for (int l = 0; l < L; l++) { if (f) f[at + 6 * n * l] = (float)s[l]; else d[at + 6 * n * l] = s[l]; } }
      }
    }
  });
  if (dry) throw std::bad_alloc();
  return folded;
}
/* four elements with their gradients in S; lane l of them goes to one solid */
bool gradients(const Elem &E, const NlJob &J, i64 e, i64 e1, Work &S, i64 *bad) {
  load(J.X, J.conn, E.npe, e, e1, S.xe); int b = grad3(S.xe, E.k, E.im ? &E.c : nullptr, E.npe, S.G, S.W, S.J); if (b < 0 && E.brick20) b = fix20(E, S); if (b >= 0) { *bad = std::min(e + b, e1 - 1); return false; }
  if (E.vol) volBasis(E.k, E.vol, S);
  return true;
}
void take(const Elem &E, const NlJob &J, i64 e, int l, const Work &S, Solid &Q) {
  const int n = E.npe + E.im, ng = E.k.n; Q.n = n; Q.ng = ng; Q.na = 3 * E.im; Q.vol = E.vol; Q.keep = E.keep; Q.large = J.large; Q.law = J.law;
  for (int i = 0; i < 3 * ng * n; i++) Q.G[i] = S.G[i][l]; for (int g = 0; g < ng; g++) Q.W[g] = S.W[g][l]; for (int i = 0; i < E.vol * ng; i++) Q.PH[i] = S.PH[i][l];
  const int *c = J.conn + e * E.npe; for (int g = 0; g < ng; g++) { double t = 0; if (J.T) { for (int k = 0; k < E.npe; k++) t += E.k.N[g * E.npe + k] * J.T[c[k]]; t = J.alpha * (t - J.Tref); } Q.HOT[g] = t; }
}
/* forces, new history and (with J.a) tangents of a block. Returns the first element that could not be worked out, or -1; -2: does not fit the pattern */
i64 nonlinear(const NlJob &J) {
  const Elem &E = *J.E; const int m = 3 * E.npe; if (J.ne <= 0) return -1;
  Batches B(m, J.ne, J.a ? J.ptr : nullptr, J.idx, J.n); std::atomic<bool> dry{false}; std::atomic<i64> failed{J.ne}; Buf fb, pb; double *fe = fb.need((size_t)(B.room * CHUNK * m)), *pe = J.push ? pb.need((size_t)(B.room * CHUNK * m)) : nullptr; List dlo(B.room), dhi(B.room);
  for (i64 b = 0; b < B.nb; b++) {
    par(B.size(b), [&](i64 q) {
      thread_local Buf sb; Work *S; Solid *Q; try { S = work(); Q = reinterpret_cast<Solid *>(sb.need(sizeof(Solid) / 8 + 1)); } catch (...) { dry = true; return; }
      const i64 e0 = (b + q * B.nb) * CHUNK, e1 = std::min(e0 + CHUNK, J.ne); int mn = 2147483647, mx = -1, d0 = 2147483647, d1 = -1; auto fail = [&](i64 e) { i64 was = failed.load(); while (e < was && !failed.compare_exchange_weak(was, e)) {} };
      for (i64 e = e0; e < e1; e++) {
        const int l = (int)((e - e0) & 3); i64 bad; if (!l && !gradients(E, J, e, e1, *S, &bad)) { fail(bad); return; }
        take(E, J, e, l, *S, *Q); const int *d = J.dofs + e * m; const i64 at = q * CHUNK + e - e0; bool pushed = false;
        for (int i = 0; i < m; i++) { Q->UA[i] = J.u[d[i]]; d0 = std::min(d0, d[i]); d1 = std::max(d1, d[i]); if (J.push && J.push[d[i]] != 0) pushed = true; }
        bool ok = Q->solve(J.h0 + e * J.ns, J.h1 + e * J.ns, J.at); double *f = fe + at * m; for (int i = 0; i < m && ok; i++) { if (!(std::fabs(Q->FA[i]) < 1e300)) ok = false; f[i] = Q->FA[i]; }
        if (!ok) { fail(e); return; }
        if (!J.a) continue;
        int order[60]; const int k = B.sort(at, J.eq + e * m, order), N = 3 * Q->n; if (pe) std::fill(pe + at * m, pe + (at + 1) * m, 0.0); if (!k && !pushed) continue;
        Q->tangent(0); double *K = Q->KK; for (int p = N - 1; p >= N - Q->na; p--) { const double *r = K + p * N, z = 1 / r[p]; for (int i = 0; i < p; i++) { const double w = r[i] * z; double *t = K + i * N; for (int j = 0; j <= i; j++) t[j] -= w * r[j]; } }
        if (k) { mn = std::min(mn, B.eqs[at * m]); mx = std::max(mx, B.eqs[at * m + k - 1]); B.keep(at, order, K, N, 1, 1); }
        if (pushed) { double *y = pe + at * m; for (int i = 0; i < m; i++) { double s = 0; for (int j = 0; j < m; j++) s += (i >= j ? K[i * N + j] : K[j * N + i]) * J.push[d[j]]; y[i] = s; } }
      }
      B.lo[q] = mn; B.hi[q] = mx; dlo[q] = d0; dhi[q] = d1;
    });
    if (dry) throw std::bad_alloc();
    if (failed < J.ne) return failed;
    sumUp(fe, J.dofs, m, J.ne, b, B.nb, B.size(b), dlo, dhi, J.f, J.nf); if (pe && J.a) sumUp(pe, J.dofs, m, J.ne, b, B.nb, B.size(b), dlo, dhi, J.kg, J.nf);
    if (J.a && !B.collect(b, J.a)) return -2;
  }
  return -1;
}
/* stress, strain and plastic strain at the nodes from a stored history: solidStressNL in js/elements.js */
i64 stressNl(const NlJob &J) {
  const Elem &E = *J.E; const int n = E.npe, ng = E.k.n, m = 3 * n; std::atomic<bool> dry{false}; std::atomic<i64> failed{J.ne};
  par((J.ne + CHUNK - 1) / CHUNK, [&](i64 q) {
    thread_local Buf sb; Work *S; Solid *Q; try { S = work(); Q = reinterpret_cast<Solid *>(sb.need(sizeof(Solid) / 8 + 1)); } catch (...) { dry = true; return; }
    const i64 e0 = q * CHUNK, e1 = std::min(e0 + CHUNK, J.ne); auto fail = [&](i64 e) { i64 was = failed.load(); while (e < was && !failed.compare_exchange_weak(was, e)) {} };
    for (i64 e = e0; e < e1; e++) {
      const int l = (int)((e - e0) & 3); i64 bad; if (!l && !gradients(E, J, e, e1, *S, &bad)) { fail(bad); return; }
      take(E, J, e, l, *S, *Q); for (int i = 0; i < m; i++) Q->UA[i] = J.u[J.dofs[e * m + i]];
      if (!Q->solve(J.h0 + e * J.ns, nullptr, J.at)) { fail(e); return; }
      bool flow = false; double p = 0, V = 0; for (int g = 0; g < ng; g++) { if (Q->PG[g] > 0) flow = true; p += (Q->W[g] * Q->trace(g)) / 3; V += Q->W[g]; } p /= V; const bool even = E.vol && n == 10; /* the pressure of a tet10 is one value per element */
      double SG[6 * MAXG]; for (int g = 0; g < ng; g++) { const double v = J.large ? 1 / Q->TH[g] : 1, d = even ? p - Q->trace(g) / 3 : 0; for (int k = 0; k < 6; k++) SG[6 * g + k] = (Q->TA[6 * g + k] + (k < 3 ? d : 0)) * v; }
      auto spread = [&](const double *v, double *out, int w, bool copy) { for (int a = 0; a < n; a++) for (int i = 0; i < w; i++) { if (copy) { const int g = J.near[2 * a], h = J.near[2 * a + 1]; out[w * a + i] = g == h ? v[w * g + i] : (v[w * g + i] + v[w * h + i]) / 2; } else { double s = 0; for (int g = 0; g < ng; g++) s += J.fit[a * ng + g] * v[w * g + i]; out[w * a + i] = s; } } };
      spread(SG, J.sig + 6 * n * e, 6, flow); spread(Q->EA, J.eps + 6 * n * e, 6, flow); if (J.epeq) spread(Q->PG, J.epeq + n * e, 1, true);
    }
  });
  if (dry) throw std::bad_alloc();
  return failed < J.ne ? failed.load() : -1;
}
}  // namespace
const ElemKern ELEM = {add, mul, stress, nonlinear, stressNl};
}  // namespace cw
