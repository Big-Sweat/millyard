/* Included by kern_base.cpp, kern_avx2.cpp and kern_avx512.cpp, each with its own compiler flags. Defines the table KTABLE.
   Panels are stored row by row, so the left operand of a product is read in place (one broadcast per entry) and only the right one is packed. */
#include "kern.h"
#include <cmath>
#include <cstring>
#if defined(_MSC_VER)
#define FORCE __forceinline
#else
#define FORCE inline __attribute__((always_inline))
#endif
#if defined(K_AVX512)
#include <immintrin.h>
typedef __m512d V;
#define VW 8
#define VMR 12
FORCE V ld(const double *p) { return _mm512_loadu_pd(p); }
FORCE void st(double *p, V a) { _mm512_storeu_pd(p, a); }
FORCE V spl(double a) { return _mm512_set1_pd(a); }
FORCE V add(V a, V b) { return _mm512_add_pd(a, b); }
FORCE V sub(V a, V b) { return _mm512_sub_pd(a, b); }
FORCE V mul(V a, V b) { return _mm512_mul_pd(a, b); }
FORCE V madd(V a, V b, V c) { return _mm512_fmadd_pd(a, b, c); }
FORCE V nmadd(V a, V b, V c) { return _mm512_fnmadd_pd(a, b, c); }
FORCE V swp(V a) { return _mm512_permute_pd(a, 0x55); }
FORCE V alt(V a) { return _mm512_castsi512_pd(_mm512_xor_si512(_mm512_castpd_si512(a), _mm512_set_epi64(0, INT64_MIN, 0, INT64_MIN, 0, INT64_MIN, 0, INT64_MIN))); }
FORCE double sum(V a) { return _mm512_reduce_add_pd(a); }
#elif defined(K_AVX2)
#include <immintrin.h>
typedef __m256d V;
#define VW 4
#define VMR 6
FORCE V ld(const double *p) { return _mm256_loadu_pd(p); }
FORCE void st(double *p, V a) { _mm256_storeu_pd(p, a); }
FORCE V spl(double a) { return _mm256_set1_pd(a); }
FORCE V add(V a, V b) { return _mm256_add_pd(a, b); }
FORCE V sub(V a, V b) { return _mm256_sub_pd(a, b); }
FORCE V mul(V a, V b) { return _mm256_mul_pd(a, b); }
FORCE V madd(V a, V b, V c) { return _mm256_fmadd_pd(a, b, c); }
FORCE V nmadd(V a, V b, V c) { return _mm256_fnmadd_pd(a, b, c); }
FORCE V swp(V a) { return _mm256_permute_pd(a, 5); }
FORCE V alt(V a) { return _mm256_xor_pd(a, _mm256_set_pd(0.0, -0.0, 0.0, -0.0)); } /* negates the even places */
FORCE double sum(V a) { __m128d s = _mm_add_pd(_mm256_castpd256_pd128(a), _mm256_extractf128_pd(a, 1)); return _mm_cvtsd_f64(_mm_add_sd(s, _mm_unpackhi_pd(s, s))); }
#elif defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
typedef float64x2_t V;
#define VW 2
#define VMR 12
FORCE V ld(const double *p) { return vld1q_f64(p); }
FORCE void st(double *p, V a) { vst1q_f64(p, a); }
FORCE V spl(double a) { return vdupq_n_f64(a); }
FORCE V add(V a, V b) { return vaddq_f64(a, b); }
FORCE V sub(V a, V b) { return vsubq_f64(a, b); }
FORCE V mul(V a, V b) { return vmulq_f64(a, b); }
FORCE V madd(V a, V b, V c) { return vfmaq_f64(c, a, b); }
FORCE V nmadd(V a, V b, V c) { return vfmsq_f64(c, a, b); }
FORCE V swp(V a) { return vextq_f64(a, a, 1); }
FORCE V alt(V a) { return vsetq_lane_f64(-vgetq_lane_f64(a, 0), a, 0); }
FORCE double sum(V a) { return vaddvq_f64(a); }
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
typedef __m128d V;
#define VW 2
#define VMR 6
FORCE V ld(const double *p) { return _mm_loadu_pd(p); }
FORCE void st(double *p, V a) { _mm_storeu_pd(p, a); }
FORCE V spl(double a) { return _mm_set1_pd(a); }
FORCE V add(V a, V b) { return _mm_add_pd(a, b); }
FORCE V sub(V a, V b) { return _mm_sub_pd(a, b); }
FORCE V mul(V a, V b) { return _mm_mul_pd(a, b); }
FORCE V madd(V a, V b, V c) { return add(c, mul(a, b)); }
FORCE V nmadd(V a, V b, V c) { return sub(c, mul(a, b)); }
FORCE V swp(V a) { return _mm_shuffle_pd(a, a, 1); }
FORCE V alt(V a) { return _mm_xor_pd(a, _mm_set_pd(0.0, -0.0)); }
FORCE double sum(V a) { return _mm_cvtsd_f64(a) + _mm_cvtsd_f64(_mm_unpackhi_pd(a, a)); }
#else
struct V { double a, b; };
#define VW 2
#define VMR 6
FORCE V ld(const double *p) { V r = {p[0], p[1]}; return r; }
FORCE void st(double *p, V a) { p[0] = a.a; p[1] = a.b; }
FORCE V spl(double a) { V r = {a, a}; return r; }
FORCE V add(V a, V b) { V r = {a.a + b.a, a.b + b.b}; return r; }
FORCE V sub(V a, V b) { V r = {a.a - b.a, a.b - b.b}; return r; }
FORCE V mul(V a, V b) { V r = {a.a * b.a, a.b * b.b}; return r; }
FORCE V madd(V a, V b, V c) { return add(c, mul(a, b)); }
FORCE V nmadd(V a, V b, V c) { return sub(c, mul(a, b)); }
FORCE V swp(V a) { V r = {a.b, a.a}; return r; }
FORCE V alt(V a) { V r = {-a.a, a.b}; return r; }
FORCE double sum(V a) { return a.a + a.b; }
#endif

namespace cw {
namespace {
constexpr int MR = VMR, NR = 2 * VW;

/* R rows by N vectors. The accumulators have names of their own because not every compiler keeps an array of vectors in registers. */
#define EACH(X) X(0) X(1) X(2) X(3) X(4) X(5) X(6) X(7) X(8) X(9) X(10) X(11)
template <int R, int N, bool SUB> void micro(const double *a, i64 rs, i64 cs, i64 k, const double *b, double *o, i64 ldo) {
#define DECL(i) V c##i = spl(0), e##i = c##i; (void)c##i; (void)e##i; const double *a##i = a + (i < R ? i : 0) * rs; (void)a##i;
  EACH(DECL)
  for (i64 q = 0; q < k; q++, b += N * VW) {
    const V x = ld(b); V y = x; if constexpr (N > 1) y = ld(b + VW);
#define STEP(i) if constexpr (i < R) { const V z = spl(a##i[q * cs]); c##i = madd(z, x, c##i); if constexpr (N > 1) e##i = madd(z, y, e##i); }
    EACH(STEP)
    (void)y;
  }
#define OUT(i) if constexpr (i < R) { double *t = o + i * ldo; st(t, SUB ? sub(ld(t), c##i) : c##i); if constexpr (N > 1) st(t + VW, SUB ? sub(ld(t + VW), e##i) : e##i); }
  EACH(OUT)
#undef DECL
#undef STEP
#undef OUT
}
template <int N, bool SUB> FORCE void rowsOf(int r, const double *a, i64 rs, i64 cs, i64 k, const double *b, double *o, i64 ldo) {
#define ONE(i) case i + 1: if constexpr (i < MR) micro<(i < MR ? i + 1 : 1), N, SUB>(a, rs, cs, k, b, o, ldo); break;
  switch (r) { EACH(ONE) }
#undef ONE
}

void packB(const double *B, i64 ldb, i64 n, i64 k, const double *d, int cz, double *o) {
  if (!cz) {
    for (i64 j = 0; j < n; j += NR, o += NR * k) {
      const i64 c = n - j < NR ? n - j : NR;
      if (c == NR) {
        const double *p = B + j * ldb;
        for (i64 q = 0; q < k; q++) { const double e = d[q]; double *t = o + q * NR; for (int i = 0; i < NR; i++) t[i] = p[i * ldb + q] * e; }
      } else for (i64 i = 0; i < NR; i++) { const double *p = B + (j + i) * ldb; double *t = o + i; if (i < c) for (i64 q = 0; q < k; q++) t[q * NR] = p[q] * d[q]; else for (i64 q = 0; q < k; q++) t[q * NR] = 0; }
    }
    return;
  }
  /* complex: C -= A D B' is a real product once each number b of B D stands for the 2x2 block (re im; -im re) */
  for (i64 j = 0; j < n; j += NR, o += NR * k) for (i64 i = 0; i < NR; i += 2) {
    double *t = o + i;
    if (j + i >= n) { for (i64 q = 0; q < k; q++) t[q * NR] = t[q * NR + 1] = 0; continue; }
    const double *p = B + ((j + i) >> 1) * ldb;
    for (i64 q = 0; q < k; q += 2) { const double r = p[q] * d[q] - p[q + 1] * d[q + 1], m = p[q] * d[q + 1] + p[q + 1] * d[q]; double *u = t + q * NR; u[0] = r; u[1] = m; u[NR] = -m; u[NR + 1] = r; }
  }
}

void update(const double *A, i64 lda, i64 m, const double *pb, i64 n, i64 k, double *T, i64 ldt, const int *rowmap, const int *colmap, i64 low, int cz) {
  alignas(64) double buf[MR * (NB + NR)];
  const i64 lb = NB + NR;
  for (i64 i = 0; i < m; i += MR) {
    const int r = (int)(m - i < MR ? m - i : MR); i64 lim = n;
    if (low >= 0) { const i64 c = (i + r + low) * (cz ? 2 : 1); if (c < lim) lim = c; }
    const double *a = A + i * lda;
    if (!rowmap && !colmap) {
      double *t = T + i * ldt; i64 j = 0;
      for (; j + NR <= lim; j += NR) rowsOf<2, true>(r, a, lda, 1, k, pb + j * k, t + j, ldt);
      if (j < lim) { rowsOf<2, false>(r, a, lda, 1, k, pb + j * k, buf, lb); for (int q = 0; q < r; q++) for (i64 c = j; c < lim; c++) t[q * ldt + c] -= buf[q * lb + c - j]; }
      continue;
    }
    for (i64 j = 0; j < lim; j += NR) rowsOf<2, false>(r, a, lda, 1, k, pb + j * k, buf + j, lb);
    for (int q = 0; q < r; q++) {
      double *t = T + (rowmap ? (i64)rowmap[i + q] : i + q) * ldt; const double *s = buf + q * lb;
      if (!colmap) { i64 j = 0; for (; j + VW <= lim; j += VW) st(t + j, sub(ld(t + j), ld(s + j))); for (; j < lim; j++) t[j] -= s[j]; }
      else if (cz) for (i64 j = 0; j < lim; j += 2) { double *u = t + 2 * (i64)colmap[j >> 1]; u[0] -= s[j]; u[1] -= s[j + 1]; }
      else for (i64 j = 0; j < lim; j++) t[colmap[j]] -= s[j];
    }
  }
}

/* several rows at a time, turned so that a vector runs across rows */
void trsm(const double *L, i64 ldl, i64 w, double *X, i64 ldx, i64 m, int cz) {
  enum { R = 4 * VW };
  alignas(64) double t[TB * R], u[TB * R];
  if (!cz) {
    double iv[TB]; for (i64 j = 0; j < w; j++) iv[j] = 1 / L[j * ldl + j];
    for (i64 i = 0; i < m; i += R) {
      const int r = (int)(m - i < R ? m - i : R); double *x = X + i * ldx;
      if (r < R) std::memset(t, 0, sizeof t);
      for (int q = 0; q < r; q++) for (i64 j = 0; j < w; j++) t[R * j + q] = x[q * ldx + j];
      for (i64 j = 1; j < w; j++) {
        const double *l = L + j * ldl; double *d = t + R * j;
        V a = ld(d), b = ld(d + VW), c = ld(d + 2 * VW), e = ld(d + 3 * VW);
        for (i64 k = 0; k < j; k++) { const double *s = t + R * k; const V f = spl(l[k]); a = nmadd(f, ld(s), a); b = nmadd(f, ld(s + VW), b); c = nmadd(f, ld(s + 2 * VW), c); e = nmadd(f, ld(s + 3 * VW), e); }
        st(d, a); st(d + VW, b); st(d + 2 * VW, c); st(d + 3 * VW, e);
      }
      for (int q = 0; q < r; q++) for (i64 j = 0; j < w; j++) x[q * ldx + j] = t[R * j + q] * iv[j];
    }
    return;
  }
  for (i64 i = 0; i < m; i += R) {
    const int r = (int)(m - i < R ? m - i : R); double *x = X + 2 * i * ldx;
    if (r < R) { std::memset(t, 0, sizeof t); std::memset(u, 0, sizeof u); }
    for (int q = 0; q < r; q++) for (i64 j = 0; j < w; j++) { t[R * j + q] = x[2 * (q * ldx + j)]; u[R * j + q] = x[2 * (q * ldx + j) + 1]; }
    for (i64 j = 1; j < w; j++) {
      const double *l = L + 2 * j * ldl;
      for (int v = 0; v < R; v += VW) {
        V a = ld(t + R * j + v), b = ld(u + R * j + v);
        for (i64 k = 0; k < j; k++) { const V fr = spl(l[2 * k]), fi = spl(l[2 * k + 1]), p = ld(t + R * k + v), q = ld(u + R * k + v); a = madd(fi, q, nmadd(fr, p, a)); b = nmadd(fi, p, nmadd(fr, q, b)); }
        st(t + R * j + v, a); st(u + R * j + v, b);
      }
    }
    for (i64 j = 0; j < w; j++) { const double *e = L + 2 * (j * ldl + j), g = 1 / (e[0] * e[0] + e[1] * e[1]), ir = e[0] * g, ii = -e[1] * g; for (int q = 0; q < r; q++) { const double a = t[R * j + q], b = u[R * j + q]; double *o = x + 2 * (q * ldx + j); o[0] = a * ir - b * ii; o[1] = a * ii + b * ir; } }
  }
}

double dot(i64 n, const double *a, const double *b) {
  V s = spl(0), t = s, u = s, v = s; i64 i = 0;
  for (; i + 4 * VW <= n; i += 4 * VW) { s = madd(ld(a + i), ld(b + i), s); t = madd(ld(a + i + VW), ld(b + i + VW), t); u = madd(ld(a + i + 2 * VW), ld(b + i + 2 * VW), u); v = madd(ld(a + i + 3 * VW), ld(b + i + 3 * VW), v); }
  for (; i + VW <= n; i += VW) s = madd(ld(a + i), ld(b + i), s);
  double r = sum(add(add(s, t), add(u, v)));
  for (; i < n; i++) r += a[i] * b[i];
  return r;
}
void axpy(i64 n, double a, const double *x, double *y) {
  const V f = spl(a); i64 i = 0;
  for (; i + VW <= n; i += VW) st(y + i, madd(f, ld(x + i), ld(y + i)));
  for (; i < n; i++) y[i] += a * x[i];
}
void mv(const double *P, i64 l, i64 m, i64 w, const double *y, double *o) {
  i64 i = 0;
  for (; i + 4 <= m; i += 4, P += 4 * l) {
    const double *p1 = P + l, *p2 = p1 + l, *p3 = p2 + l; V a = spl(0), b = a, c = a, d = a; i64 k = 0;
    for (; k + VW <= w; k += VW) { const V v = ld(y + k); a = madd(ld(P + k), v, a); b = madd(ld(p1 + k), v, b); c = madd(ld(p2 + k), v, c); d = madd(ld(p3 + k), v, d); }
    double q0 = sum(a), q1 = sum(b), q2 = sum(c), q3 = sum(d);
    for (; k < w; k++) { const double z = y[k]; q0 += P[k] * z; q1 += p1[k] * z; q2 += p2[k] * z; q3 += p3[k] * z; }
    o[i] = q0; o[i + 1] = q1; o[i + 2] = q2; o[i + 3] = q3;
  }
  for (; i < m; i++, P += l) o[i] = dot(w, P, y);
}
void mtv(const double *P, i64 l, i64 m, i64 w, const double *z, double *y) {
  i64 i = 0;
  for (; i + 4 <= m; i += 4, P += 4 * l) {
    const double *p1 = P + l, *p2 = p1 + l, *p3 = p2 + l; const V a = spl(z[i]), b = spl(z[i + 1]), c = spl(z[i + 2]), d = spl(z[i + 3]); i64 k = 0;
    for (; k + VW <= w; k += VW) st(y + k, nmadd(ld(p3 + k), d, nmadd(ld(p2 + k), c, nmadd(ld(p1 + k), b, nmadd(ld(P + k), a, ld(y + k))))));
    for (; k < w; k++) y[k] -= P[k] * z[i] + p1[k] * z[i + 1] + p2[k] * z[i + 2] + p3[k] * z[i + 3];
  }
  for (; i < m; i++, P += l) axpy(w, -z[i], P, y);
}
/* complex, m and w in complex numbers, ld in doubles */
void mvz(const double *P, i64 l, i64 m, i64 w, const double *y, double *o) {
  for (i64 i = 0; i < m; i++, P += l) {
    V a = spl(0), b = a; i64 k = 0; const i64 n = 2 * w;
    for (; k + VW <= n; k += VW) { const V p = ld(P + k), v = ld(y + k); a = madd(p, v, a); b = madd(p, swp(v), b); } /* a: re*re, im*im   b: re*im, im*re */
    double r = -sum(alt(a)), s = sum(b); /* r: even places minus odd places */
    for (; k < n; k += 2) { r += P[k] * y[k] - P[k + 1] * y[k + 1]; s += P[k] * y[k + 1] + P[k + 1] * y[k]; }
    o[2 * i] = r; o[2 * i + 1] = s;
  }
}
void mtvz(const double *P, i64 l, i64 m, i64 w, const double *z, double *y) {
  for (i64 i = 0; i < m; i++, P += l) {
    const double r = z[2 * i], s = z[2 * i + 1]; const V a = spl(r), b = alt(spl(s)); i64 k = 0; const i64 n = 2 * w;
    for (; k + VW <= n; k += VW) { const V p = ld(P + k); st(y + k, nmadd(swp(p), b, nmadd(p, a, ld(y + k)))); }
    for (; k < n; k += 2) { const double p = P[k], q = P[k + 1]; y[k] -= p * r - q * s; y[k + 1] -= p * s + q * r; }
  }
}
void mm(const double *a, i64 rs, i64 cs, i64 m, i64 k, const double *b, double *T, int R) {
  for (i64 i = 0; i < m; i += MR) {
    const int r = (int)(m - i < MR ? m - i : MR);
    if (R == VW) rowsOf<1, true>(r, a + i * rs, rs, cs, k, b, T + i * R, R); else rowsOf<2, true>(r, a + i * rs, rs, cs, k, b, T + i * R, R);
  }
}
/* Y -= P' X with R numbers per row of X and Y. Goes along the rows of P, eight at a time, so memory streams */
template <int G, int N> FORCE void mtmRows(const double *P, i64 l, i64 c, const double *x, double *Y) {
  const double *p[G]; V a[G], b[G]; for (int g = 0; g < G; g++) { p[g] = P + g * l; a[g] = ld(x + g * N * VW); b[g] = a[g]; if constexpr (N > 1) b[g] = ld(x + g * N * VW + VW); }
  for (i64 j = 0; j < c; j++, Y += N * VW) {
    V y = ld(Y), z = y; if constexpr (N > 1) z = ld(Y + VW);
    for (int g = 0; g < G; g++) { const V f = spl(p[g][j]); y = nmadd(f, a[g], y); if constexpr (N > 1) z = nmadd(f, b[g], z); }
    st(Y, y); if constexpr (N > 1) st(Y + VW, z);
  }
}
template <int N> void mtmN(const double *P, i64 l, i64 m, i64 c, const double *x, double *Y) {
  i64 i = 0; for (; i + 8 <= m; i += 8) mtmRows<8, N>(P + i * l, l, c, x + i * N * VW, Y);
  for (; i + 2 <= m; i += 2) mtmRows<2, N>(P + i * l, l, c, x + i * N * VW, Y);
  if (i < m) mtmRows<1, N>(P + i * l, l, c, x + i * N * VW, Y);
}
void mtm(const double *P, i64 l, i64 m, i64 c, const double *x, double *Y, int R) { if (R == VW) mtmN<1>(P, l, m, c, x, Y); else mtmN<2>(P, l, m, c, x, Y); }
}  // namespace
extern const Kern KTABLE;
const Kern KTABLE = {KNAME, VW, VMR, 2 * VW, KRATE, packB, update, trsm, mv, mtv, mvz, mtvz, mm, mtm, dot, axpy};
}  // namespace cw
