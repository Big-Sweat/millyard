/* The inner loops of mg.h. Included by mg.cpp (every computer) and mg_avx2.cpp (AVX2 + FMA), each with its own compiler flags. Defines the table MTABLE. */
#include "mg.h"
#include <cmath>
#include <cstring>
#if defined(_MSC_VER)
#include <intrin.h>
#define MG_INL __forceinline
#else
#define MG_INL inline __attribute__((always_inline))
#endif
#if defined(M_AVX2)
#include <immintrin.h>
#elif defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#endif
namespace cw {
namespace MSPACE {
/* V2: two doubles, V4: four */
#if defined(M_AVX2) || defined(__SSE2__) || (defined(_M_X64) && !defined(_M_ARM64))
typedef __m128d V2;
MG_INL V2 ld2(const double *p) { return _mm_loadu_pd(p); }
MG_INL V2 ld2(const float *p) { return _mm_cvtps_pd(_mm_castsi128_ps(_mm_loadl_epi64(reinterpret_cast<const __m128i *>(p)))); }
MG_INL void st2(double *p, V2 a) { _mm_storeu_pd(p, a); }
MG_INL void st2(float *p, V2 a) { _mm_storel_epi64(reinterpret_cast<__m128i *>(p), _mm_castps_si128(_mm_cvtpd_ps(a))); }
MG_INL V2 bc2(double a) { return _mm_set1_pd(a); }
MG_INL V2 mul(V2 a, V2 b) { return _mm_mul_pd(a, b); }
MG_INL V2 add(V2 a, V2 b) { return _mm_add_pd(a, b); }
MG_INL V2 minus(V2 a, V2 b) { return _mm_sub_pd(a, b); }
MG_INL V2 low(V2 a, V2 b) { return _mm_unpacklo_pd(a, b); }
MG_INL V2 high(V2 a, V2 b) { return _mm_unpackhi_pd(a, b); }
#if defined(M_AVX2)
MG_INL V2 fma(V2 a, V2 b, V2 c) { return _mm_fmadd_pd(a, b, c); }
#else
MG_INL V2 fma(V2 a, V2 b, V2 c) { return _mm_add_pd(_mm_mul_pd(a, b), c); }
#endif
#elif defined(__aarch64__) || defined(_M_ARM64)
typedef float64x2_t V2;
MG_INL V2 ld2(const double *p) { return vld1q_f64(p); }
MG_INL V2 ld2(const float *p) { return vcvt_f64_f32(vld1_f32(p)); }
MG_INL void st2(double *p, V2 a) { vst1q_f64(p, a); }
MG_INL void st2(float *p, V2 a) { vst1_f32(p, vcvt_f32_f64(a)); }
MG_INL V2 bc2(double a) { return vdupq_n_f64(a); }
MG_INL V2 mul(V2 a, V2 b) { return vmulq_f64(a, b); }
MG_INL V2 add(V2 a, V2 b) { return vaddq_f64(a, b); }
MG_INL V2 minus(V2 a, V2 b) { return vsubq_f64(a, b); }
MG_INL V2 fma(V2 a, V2 b, V2 c) { return vfmaq_f64(c, a, b); }
MG_INL V2 low(V2 a, V2 b) { return vzip1q_f64(a, b); }
MG_INL V2 high(V2 a, V2 b) { return vzip2q_f64(a, b); }
#else
struct V2 { double a, b; };
MG_INL V2 ld2(const double *p) { return {p[0], p[1]}; }
MG_INL V2 ld2(const float *p) { return {p[0], p[1]}; }
MG_INL void st2(double *p, V2 a) { p[0] = a.a; p[1] = a.b; }
MG_INL void st2(float *p, V2 a) { p[0] = (float)a.a; p[1] = (float)a.b; }
MG_INL V2 bc2(double a) { return {a, a}; }
MG_INL V2 mul(V2 a, V2 b) { return {a.a * b.a, a.b * b.b}; }
MG_INL V2 add(V2 a, V2 b) { return {a.a + b.a, a.b + b.b}; }
MG_INL V2 minus(V2 a, V2 b) { return {a.a - b.a, a.b - b.b}; }
MG_INL V2 fma(V2 a, V2 b, V2 c) { return {a.a * b.a + c.a, a.b * b.b + c.b}; }
MG_INL V2 low(V2 a, V2 b) { return {a.a, b.a}; }
MG_INL V2 high(V2 a, V2 b) { return {a.b, b.b}; }
#endif
#if defined(M_AVX2)
typedef __m256d V4;
MG_INL V4 ld4(const double *p) { return _mm256_loadu_pd(p); }
MG_INL V4 ld4(const float *p) { return _mm256_cvtps_pd(_mm_loadu_ps(p)); }
MG_INL void st4(double *p, V4 a) { _mm256_storeu_pd(p, a); }
MG_INL void st4(float *p, V4 a) { _mm_storeu_ps(p, _mm256_cvtpd_ps(a)); }
MG_INL V4 bc4(double a) { return _mm256_set1_pd(a); }
MG_INL V4 mul(V4 a, V4 b) { return _mm256_mul_pd(a, b); }
MG_INL V4 add(V4 a, V4 b) { return _mm256_add_pd(a, b); }
MG_INL V4 minus(V4 a, V4 b) { return _mm256_sub_pd(a, b); }
MG_INL V4 fma(V4 a, V4 b, V4 c) { return _mm256_fmadd_pd(a, b, c); }
MG_INL V2 half(V4 a) { return _mm256_castpd256_pd128(a); }
MG_INL V4 twice(const double *p) { return _mm256_broadcast_pd(reinterpret_cast<const __m128d *>(p)); }        /* p0 p1 p0 p1 */
MG_INL V4 each2(const double *p) { return _mm256_permute4x64_pd(_mm256_castpd128_pd256(_mm_loadu_pd(p)), 0x50); } /* p0 p0 p1 p1 */
MG_INL V4 halves(V4 a, V4 b) { return _mm256_blend_pd(a, b, 12); }                                              /* a a b b */
/* three numbers at x + 3c for four places at once, turned into x's, y's and z's. Reads one number past the third */
MG_INL void gather3(const double *x, const uint32_t *c, V4 &a, V4 &b, V4 &d) {
  const V4 p = ld4(x + 3 * (i64)c[0]), q = ld4(x + 3 * (i64)c[1]), r = ld4(x + 3 * (i64)c[2]), s = ld4(x + 3 * (i64)c[3]);
  const V4 t0 = _mm256_unpacklo_pd(p, q), t1 = _mm256_unpackhi_pd(p, q), t2 = _mm256_unpacklo_pd(r, s), t3 = _mm256_unpackhi_pd(r, s);
  a = _mm256_permute2f128_pd(t0, t2, 0x20); b = _mm256_permute2f128_pd(t1, t3, 0x20); d = _mm256_permute2f128_pd(t0, t2, 0x31);
}
#else
struct V4 { V2 a, b; };
template <class S> MG_INL V4 ld4(const S *p) { return {ld2(p), ld2(p + 2)}; }
template <class S> MG_INL void st4(S *p, V4 a) { st2(p, a.a); st2(p + 2, a.b); }
MG_INL V4 bc4(double a) { const V2 v = bc2(a); return {v, v}; }
MG_INL V4 mul(V4 a, V4 b) { return {mul(a.a, b.a), mul(a.b, b.b)}; }
MG_INL V4 add(V4 a, V4 b) { return {add(a.a, b.a), add(a.b, b.b)}; }
MG_INL V4 minus(V4 a, V4 b) { return {minus(a.a, b.a), minus(a.b, b.b)}; }
MG_INL V4 fma(V4 a, V4 b, V4 c) { return {fma(a.a, b.a, c.a), fma(a.b, b.b, c.b)}; }
MG_INL V4 twice(const double *p) { const V2 v = ld2(p); return {v, v}; }
MG_INL V4 each2(const double *p) { return {bc2(p[0]), bc2(p[1])}; }
MG_INL V4 halves(V4 a, V4 b) { return {a.a, b.a}; }
MG_INL void gather3(const double *x, const uint32_t *c, V4 &a, V4 &b, V4 &d) {
  const double *p = x + 3 * (i64)c[0], *q = x + 3 * (i64)c[1], *r = x + 3 * (i64)c[2], *s = x + 3 * (i64)c[3];
  const V2 p0 = ld2(p), q0 = ld2(q), r0 = ld2(r), s0 = ld2(s);
  a = {low(p0, q0), low(r0, s0)}; b = {high(p0, q0), high(r0, s0)}; d = {low(ld2(p + 2), ld2(q + 2)), low(ld2(r + 2), ld2(s + 2))};
}
#endif
/* t += a x + b y + c z on rows of N numbers */
template <int N> MG_INL void add3(double *t, double a, double b, double c, const double *x, const double *y, const double *z) {
  if constexpr (N == 1) t[0] += a * x[0] + b * y[0] + c * z[0];
  else { st2(t, fma(bc2(a), ld2(x), fma(bc2(b), ld2(y), fma(bc2(c), ld2(z), ld2(t))))); t[2] += a * x[2] + b * y[2] + c * z[2]; }
}
/* T (BS x NK) += A x with x in rows of NK (add) or laid out like T itself (fold), and H (NK x NK) += x' T (pair): nearly all of the set-up's arithmetic. Six columns don't fit vectors of four, so there T and H are kept
   as the first four columns row by row and then the last two, two rows to a vector. */
template <int BS, int NK> struct Block {
  enum { T = BS * (NK == 3 ? 4 : 1), H = NK * (NK == 3 ? 4 : 1), N = NK == 3 ? 4 : 1 }; double a[9];
  MG_INL void set(const double *v) { for (int i = 0; i < BS * BS; i++) a[i] = v[i]; }
  MG_INL void add(double *t, const double *x) const { if constexpr (BS == 1) t[0] += a[0] * x[0]; else for (int i = 0; i < 3; i++) add3<NK>(t + i * N, a[3 * i], a[3 * i + 1], a[3 * i + 2], x, x + NK, x + 2 * NK); }
  MG_INL void fold(double *z, const double *t) const { if constexpr (BS == 1) z[0] += a[0] * t[0]; else for (int i = 0; i < 3; i++) add3<NK>(z + i * N, a[3 * i], a[3 * i + 1], a[3 * i + 2], t, t + N, t + 2 * N); }
  static MG_INL void pair(double *h, const double *x, const double *t) { if constexpr (BS == 1) h[0] += x[0] * t[0]; else for (int i = 0; i < NK; i++) add3<NK>(h + i * N, x[i], x[NK + i], x[2 * NK + i], t, t + N, t + 2 * N); }
  static MG_INL int inT(int i, int j) { return i * N + j; }
  static MG_INL int inH(int i, int j) { return i * N + j; }
};
template <> struct Block<3, 6> {
  enum { T = 20, H = 36 }; V4 c[9], p[3];
  MG_INL void set(const double *v) { for (int i = 0; i < 9; i++) c[i] = bc4(v[i]); for (int k = 0; k < 3; k++) p[k] = halves(c[k], c[3 + k]); }
  MG_INL void add(double *t, const double *x) const { put(t, x, x + 6, x + 12, x + 4, x + 10, x + 16); }
  MG_INL void fold(double *z, const double *t) const { put(z, t, t + 4, t + 8, t + 12, t + 14, t + 16); }
  MG_INL void put(double *t, const double *x, const double *y, const double *z, const double *x4, const double *y4, const double *z4) const {
    const V4 a = ld4(x), b = ld4(y), d = ld4(z); for (int i = 0; i < 3; i++) st4(t + 4 * i, fma(c[3 * i], a, fma(c[3 * i + 1], b, fma(c[3 * i + 2], d, ld4(t + 4 * i)))));
    const V4 e = twice(x4), f = twice(y4), g = twice(z4); st4(t + 12, fma(p[0], e, fma(p[1], f, fma(p[2], g, ld4(t + 12))))); st4(t + 16, fma(c[6], e, fma(c[7], f, fma(c[8], g, ld4(t + 16)))));
  }
  static MG_INL void pair(double *h, const double *x, const double *t) {
    const V4 a = ld4(t), b = ld4(t + 4), d = ld4(t + 8); for (int i = 0; i < 6; i++) st4(h + 4 * i, fma(bc4(x[i]), a, fma(bc4(x[6 + i]), b, fma(bc4(x[12 + i]), d, ld4(h + 4 * i)))));
    const V4 e = each2(t + 12), f = each2(t + 14), g = each2(t + 16); for (int i = 0; i < 3; i++) st4(h + 24 + 4 * i, fma(twice(x + 2 * i), e, fma(twice(x + 6 + 2 * i), f, fma(twice(x + 12 + 2 * i), g, ld4(h + 24 + 4 * i)))));
  }
  static MG_INL int inT(int i, int j) { return j < 4 ? 4 * i + j : 12 + 2 * i + j - 4; }
  static MG_INL int inH(int i, int j) { return j < 4 ? 4 * i + j : 24 + 4 * (i >> 1) + 2 * (j - 4) + (i & 1); }
};
template <class S> MG_INL const S *vals(const Slab &c);
template <> MG_INL const float *vals<float>(const Slab &c) { return c.f; }
template <> MG_INL const double *vals<double>(const Slab &c) { return c.d; }
/* one block out of the sliced form */
template <class S> MG_INL void take9(const S *v, double *a) { for (int m = 0; m < 9; m++) a[m] = v[32 * m]; }

template <class S> double mulT(const Ell &A, const double *D, const double *x, double *y, i64 s0, i64 s1) {
  double dot = 0;
  for (i64 s = s0; s < s1; s++) {
    const Slab &c = A.slab[A.of[s]]; const i64 p0 = c.sp[s - c.s0], w = (c.sp[s - c.s0 + 1] - p0) >> 5, r0 = 32 * s; const int n = (int)(A.rows - r0 < 32 ? A.rows - r0 : 32); const uint32_t *cols = c.cols + p0;
    if (A.bs == 1) {
      double a[32] = {0}; const S *v = vals<S>(c) + p0;
      for (i64 k = 0; k < w; k++, v += 32, cols += 32) for (int l = 0; l < 32; l++) a[l] += v[l] * x[cols[l]];
      for (int l = 0; l < n; l++) { const double t = a[l] + D[r0 + l] * x[r0 + l]; y[r0 + l] = t; dot += t * x[r0 + l]; }
      continue;
    }
    alignas(32) double a[96] = {0}; const S *v = vals<S>(c) + p0 * 9;
    for (i64 k = 0; k < w; k++, v += 288, cols += 32) for (int l = 0; l < 32; l += 4) {
      V4 x0, x1, x2; gather3(x, cols + l, x0, x1, x2);
      for (int i = 0; i < 3; i++) { const S *q = v + 96 * i + l; double *t = a + 32 * i + l; st4(t, fma(ld4(q), x0, fma(ld4(q + 32), x1, fma(ld4(q + 64), x2, ld4(t))))); }
    }
    const double *d = D + 9 * r0, *xi = x + 3 * r0; double *yi = y + 3 * r0;
    for (int l = 0; l < n; l++, d += 9, xi += 3, yi += 3) for (int i = 0; i < 3; i++) { const double t = a[32 * i + l] + d[3 * i] * xi[0] + d[3 * i + 1] * xi[1] + d[3 * i + 2] * xi[2]; yi[i] = t; dot += t * xi[i]; }
  }
  return dot;
}
double mulK(const Ell &A, const double *D, const double *x, double *y, i64 s0, i64 s1) { return A.wide ? mulT<double>(A, D, x, y, s0, s1) : mulT<float>(A, D, x, y, s0, s1); }

double relax(const Level &L, double a, const double *q, double *r, double *z, i64 r0, i64 r1) {
  const int bs = L.bs, dc = L.dc; double s = 0;
  if (q) for (i64 i = r0 * bs; i < r1 * bs; i++) r[i] -= a * q[i];
  if (bs == 1) { for (i64 i = r0; i < r1; i++) { z[i] = L.I[i] * r[i]; s += r[i] * z[i]; } return s; }
  for (i64 b = r0; b < r1; b++) {
    const float *I = L.I + 9 * b * dc; double t[3] = {0, 0, 0}; const bool two = b < 2 * L.n2;
    for (int k = 0; k < (two ? 2 : 1); k++, I += 9) { const double *x = r + 3 * (two ? (b & ~(i64)1) + k : b); for (int i = 0; i < 3; i++) t[i] += I[3 * i] * x[0] + I[3 * i + 1] * x[1] + I[3 * i + 2] * x[2]; }
    for (int i = 0; i < 3; i++) { z[3 * b + i] = t[i]; s += t[i] * r[3 * b + i]; }
  }
  return s;
}

/* rows of the finest level from the values of the matrix. What rounding to 32 bits takes off a number goes to the diagonal of its row */
void fine(const FineJob &F, i64 s0, i64 s1) {
  const Shape &S = *F.S; const Ell &A = F.L->A; const int *ptr = F.ptr, *idx = F.idx; const double *a = F.a, *end = a + ptr[S.n], scale = F.scale;
  for (i64 s = s0; s < s1; s++) {
    const Slab &c = A.slab[A.of[s]]; const i64 p0 = c.sp[s - c.s0], r0 = 32 * s; const int n = (int)(A.rows - r0 < 32 ? A.rows - r0 : 32);
    for (int l = 0; l < n; l++) {
      const i64 r = r0 + l; const int b = S.back[r]; i64 e = S.rp[r]; const i64 e1 = S.rp[r + 1]; uint32_t *cols = c.cols + p0 + l;
      if (S.bs == 1) {
        double d = 0, t = 0; float *v = c.f + p0 + l; const double dd = a[ptr[b]] * scale; bool own = false;
        for (; e < e1; e++, cols += 32, v += 32) { const int k = S.blk[e]; if (k > b && !own) { d += dd; own = true; } const double x = a[S.src[e]] * scale; const float g = (float)x; *cols = (uint32_t)S.at[k]; *v = g; d += x - g; t += g; }
        if (!own) d += dd; if (S.held[r]) d = 1; F.L->D[r] = d; F.L->S[r] = (float)(d + t); continue;
      }
      /* what goes to the diagonal, and the row sums: rows of four, columns of four for the blocks from before the diagonal */
      double d[12] = {0}, t[12] = {0}, dl[12] = {0}, tl[12] = {0}; float *v = c.f + (p0 * 9 + l); const int j0 = S.first[b], j1 = S.first[b + 1]; bool own = false;
      auto self = [&] {
        for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) { d[4 * i + j] += dl[4 * j + i]; t[4 * i + j] += tl[4 * j + i]; }
        for (int j = j0; j < j1; j++) for (int p = ptr[j]; p < ptr[j + 1] && idx[p] < j1; p++) { const int ci = S.comp[idx[p]], cj = S.comp[j]; const double x = a[p] * scale; d[4 * ci + cj] += x; if (ci != cj) d[4 * cj + ci] += x; }
        own = true;
      };
      for (; e < e1; e++, cols += 32, v += 288) {
        const int k = S.blk[e], from = S.src[e]; const bool flip = k > b; if (flip && !own) self(); *cols = (uint32_t)S.at[k];
        const int q0 = flip ? j0 : S.first[k], mc = (flip ? j1 : S.first[k + 1]) - q0, h0 = flip ? S.first[k] : j0, mr = (flip ? S.first[k + 1] : j1) - h0; /* columns q0 .., rows h0 .. of the lower triangle */
        double m[9];
        if (from >= 0 && mc == 3 && mr == 3) { /* the usual case, three numbers at a time: x, y, z are columns of the triangle, so rows of this block when it is turned over */
          const double *x = a + from, *y = x + (ptr[q0 + 1] - ptr[q0]) - 1, *z = y + (ptr[q0 + 2] - ptr[q0 + 1]) - 1; const int across = flip ? 32 : 96, down = flip ? 96 : 32; double *dd = flip ? d : dl, *tt = flip ? t : tl;
          if (z + 3 < end) { const V4 f = bc4(scale); const double *in[3] = {x, y, z}; for (int i = 0; i < 3; i++) { const V4 w = mul(ld4(in[i]), f); float g[4]; st4(g, w); const V4 b4 = ld4(g); st4(dd + 4 * i, minus(add(ld4(dd + 4 * i), w), b4)); st4(tt + 4 * i, add(ld4(tt + 4 * i), b4)); float *o = v + down * i; o[0] = g[0]; o[across] = g[1]; o[2 * across] = g[2]; } continue; }
          if (flip) for (int i = 0; i < 3; i++) { m[i] = x[i] * scale; m[3 + i] = y[i] * scale; m[6 + i] = z[i] * scale; } else for (int i = 0; i < 3; i++) { m[3 * i] = x[i] * scale; m[3 * i + 1] = y[i] * scale; m[3 * i + 2] = z[i] * scale; }
        } else {
          double w[9] = {0};
          if (from < 0) { const int *o = S.odd + 9 * (i64)~from; for (int i = 0; i < 9; i++) if (o[i] >= 0) w[i] = a[o[i]] * scale; }
          else for (int j = 0, p = from; j < mc; p += ptr[q0 + j + 1] - ptr[q0 + j] - 1, j++) for (int i = 0; i < mr; i++) w[3 * S.comp[h0 + i] + S.comp[q0 + j]] = a[p + i] * scale;
          for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) m[3 * i + j] = flip ? w[3 * j + i] : w[3 * i + j];
        }
        for (int i = 0; i < 9; i++) { const float g = (float)m[i]; const int at = i + i / 3; v[32 * i] = g; d[at] += m[i] - g; t[at] += g; }
      }
      if (!own) self();
      for (int i = 0; i < 3; i++) if (S.held[3 * r + i]) d[5 * i] = 1;
      double *D = F.L->D + 9 * r; float *R = F.L->S + 9 * r; for (int i = 0; i < 9; i++) { const int at = i + i / 3; D[i] = d[at]; R[i] = (float)(d[at] + t[at]); }
    }
  }
}

template <class S> void pullT(const Ell &A, const double *g, double *o, i64 s) {
  const Slab &c = A.slab[A.of[s]]; const i64 p0 = c.sp[s - c.s0], w = (c.sp[s - c.s0 + 1] - p0) >> 5, r0 = 32 * s; const int n = (int)(A.rows - r0 < 32 ? A.rows - r0 : 32); const uint32_t *cols = c.cols + p0;
  if (A.bs == 1) { const S *v = vals<S>(c) + p0; for (i64 k = 0; k < w; k++, v += 32, cols += 32, o += 32) for (int l = 0; l < n; l++) { const double x = v[l]; o[l] = x * x * g[r0 + l] * g[cols[l]]; } return; }
  double G[96] = {0}; for (int l = 0; l < n; l++) for (int i = 0; i < 3; i++) G[32 * i + l] = g[3 * (r0 + l) + i];
  const S *v = vals<S>(c) + p0 * 9;
  for (i64 k = 0; k < w; k++, v += 288, cols += 32, o += 32) for (int l = 0; l < 32; l += 4) {
    V4 x0, x1, x2, t = bc4(0); gather3(g, cols + l, x0, x1, x2);
    for (int i = 0; i < 3; i++) { const S *q = v + 96 * i + l; const V4 a = ld4(q), b = ld4(q + 32), d = ld4(q + 64); t = fma(fma(mul(a, a), x0, fma(mul(b, b), x1, mul(mul(d, d), x2))), ld4(G + 32 * i + l), t); }
    st4(o + l, t);
  }
}
void pull(const Ell &A, const double *g, double *w, i64 s) { if (A.wide) pullT<double>(A, g, w, s); else pullT<float>(A, g, w, s); }

/* the place of aggregate a in the row being gathered, a fresh one full of zeros the first time */
MG_INL int slot(Bag &W, int *seen, int &nl, int a, i64 size) {
  int s = seen[a]; if (s >= 0) return s;
  s = seen[a] = nl++; if (nl > W.list.n) W.list.need(2 * nl + 64); W.list.p[s] = a; if (nl * size > (i64)W.T.n) more(W.T, s * size, 2 * nl * size + 64 * size); std::memset(W.T.p + s * size, 0, (size_t)size * 8); return s;
}

/* P = Q - w D^-1 A Q, straight into its sliced form: NK/BS blocks side by side for every aggregate a row reaches, its own first */
template <class S, int BS, int NK> void smoothT(const SmoothJob &J, Bag &W, i64 u0, i64 u1) {
  typedef Block<BS, NK> K; const Level &L = *J.L; const Ell &A = L.A; int *seen = W.seen.p; const int dc = L.dc; const double *Q = J.Q; const i64 size = 2 * K::T; enum { CB = NK / BS, BB = BS * BS }; K c;
  for (i64 u = u0; u < u1; u++) {
    const int own = J.g[u]; if (own < 0) continue; const i64 b0 = L.first(u); const int nr = u < L.n2 ? 2 : 1; int nl = 0; slot(W, seen, nl, own, size);
    for (int q = 0; q < nr; q++) {
      const i64 r = b0 + q, s = r >> 5; const int l = (int)(r & 31), m = A.len[r]; const Slab &e = A.slab[A.of[s]]; const i64 p0 = e.sp[s - e.s0]; const uint32_t *cols = e.cols + p0 + l; const S *v = vals<S>(e) + p0 * BB + l;
      c.set(L.D + BB * r); c.add(W.T.p + q * K::T, Q + r * BS * NK);
      for (int k = 0; k < m; k++, cols += 32, v += 32 * BB) {
        const i64 j = *cols; const int g = J.g[L.unit(j)]; if (g < 0) continue; const int at = slot(W, seen, nl, g, size); double a[9]; if constexpr (BS == 1) a[0] = *v; else take9(v, a); c.set(a); c.add(W.T.p + at * size + q * K::T, Q + j * BS * NK);
      }
    }
    for (int q = 0; q < nr; q++) {
      const i64 r = b0 + q, s = r >> 5; const Slab &e = J.P->slab[J.P->of[s]]; const i64 p0 = e.sp[s - e.s0]; uint32_t *cols = e.cols + p0 + (r & 31); float *o = e.f + p0 * BB + (r & 31); K in[2]; for (int h = 0; h < nr; h++) { double I[9]; for (int i = 0; i < BB; i++) I[i] = J.w * L.I[(r * dc + h) * BB + i]; in[h].set(I); }
      for (int s2 = 0; s2 < nl; s2++) {
        const int a = W.list.p[s2]; const double *t = W.T.p + s2 * size; double z[K::T] = {0}; for (int h = 0; h < nr; h++) in[h].fold(z, t + h * K::T);
        if (a == own) for (int i = 0; i < BS; i++) for (int m = 0; m < NK; m++) z[K::inT(i, m)] += Q[(BS * r + i) * NK + m];
        for (int y = 0; y < CB; y++, cols += 32, o += 32 * BB) { *cols = (uint32_t)(a * CB + y); for (int i = 0; i < BS; i++) for (int m = 0; m < BS; m++) o[32 * (BS * i + m)] = (float)z[K::inT(i, BS * y + m)]; }
      }
    }
    for (int s = 0; s < nl; s++) seen[W.list.p[s]] = -1;
  }
}

/* Adds up the rows r0 .. r1-1 of P'(A P) by pairs of aggregates, upper half only. mg.cpp has laid out the piece beforehand: aggregates and rows of P have local
   numbers, in rising order for the aggregates, and the values of P are there in 64 bits (id, pr, P, and lc: the local row of P for the diagonal and every entry in turn). */
MG_INL int lowest(uint64_t v) {
#if defined(_MSC_VER)
  unsigned long i; _BitScanForward64(&i, v); return (int)i;
#else
  return __builtin_ctzll(v);
#endif
}
MG_INL i64 pairOf(Bag &W, int a, int b, i64 hs) {
  uint32_t h = 0; if (W.flat) { h = (uint32_t)(a * (int)W.ng + b); const int s = W.tab.p[h]; if (s >= 0) return s; }
  else for (h = ((uint32_t)a * 73856093u ^ (uint32_t)b * 19349663u) & (uint32_t)W.mask;; h = (h + 1) & (uint32_t)W.mask) { const int s = W.tab.p[h]; if (s < 0) break; if (W.hi.p[s] == a && W.hj.p[s] == b) return s; }
  if (W.nnz == W.cap) W.wider(hs);
  const i64 s = W.nnz++; W.hi.p[s] = a; W.hj.p[s] = b; W.tab.p[h] = (int)s; std::memset(W.H.p + s * hs, 0, (size_t)hs * 8); if (!W.flat && 2 * W.nnz > W.mask) W.rehash(); return s;
}
/* where the blocks of row r come from, one after the other in the order of the sliced matrix: that matrix itself, or the pairs behind it */
template <class S, int BS> struct FromEll {
  const S *v; MG_INL FromEll(const Level &L, i64 r) { const Slab &e = L.A.slab[L.A.of[r >> 5]]; v = vals<S>(e) + (e.sp[(r >> 5) - e.s0] * (i64)(BS * BS) + (r & 31)); }
  MG_INL void next(double *a) { if constexpr (BS == 1) a[0] = *v; else take9(v, a); v += 32 * BS * BS; }
};
template <int BS, int NK> struct FromPairs {
  enum { CB = NK / BS }; const Pairs &C; int a, x, y = 0, k, s; bool low; MG_INL FromPairs(const Level &L, i64 r) : C(L.C), a((int)(r / CB)), x((int)(r % CB)), k(L.C.lp[a]), s(L.C.cp[a]), low(true) {}
  MG_INL void next(double *o) {
    if (low && k == C.lp[a + 1]) { low = false; y = 0; }
    if (low) { const double *h = C.cv + (i64)C.ls[k] * (NK * NK); for (int i = 0; i < BS; i++) for (int j = 0; j < BS; j++) o[BS * i + j] = h[(BS * y + j) * NK + BS * x + i]; if (++y == CB) { y = 0; k++; } return; }
    if (C.cj[s] == a && y == x && ++y == CB) { y = 0; s++; } /* the diagonal block is not among the entries */
    const double *h = C.cv + (i64)s * (NK * NK); for (int i = 0; i < BS; i++) for (int j = 0; j < BS; j++) o[BS * i + j] = h[(BS * x + i) * NK + BS * y + j]; if (++y == CB) { y = 0; s++; }
  }
};
template <class From, int BS, int NK> void tripleT(const TripleJob &J, Bag &W, i64 r0, i64 r1) {
  typedef Block<BS, NK> K; K c; const Level &L = *J.L; const int *pr = W.pr.p, *id = W.id.p, *lc = W.lc.p; const double *V = W.P.p; double *T = W.T.p; uint64_t *bits = reinterpret_cast<uint64_t *>(W.bits.p); const int PS = BS * NK, words = (int)((W.ng + 63) >> 6);
  for (i64 r = r0; r < r1; r++) {
    if (!J.P->len[r]) continue; /* belongs to no aggregate, so nothing comes of it */
    const int m = L.A.len[r], me = *lc; From from(L, r);
    for (int k = -1; k < m; k++) {
      const int j = *lc++; double a[9]; if (k < 0) for (int i = 0; i < BS * BS; i++) a[i] = L.D[BS * BS * r + i]; else from.next(a); c.set(a);
      for (int q = pr[j], q1 = pr[j + 1]; q < q1; q++) {
        const int g = id[q]; double *t = T + (i64)g * K::T; const double *x = V + (i64)q * PS; uint64_t &w = bits[g >> 6]; const uint64_t bit = (uint64_t)1 << (g & 63); if (!(w & bit)) { w |= bit; std::memset(t, 0, (size_t)K::T * 8); } c.add(t, x);
      }
    }
    for (int q = pr[me]; q < pr[me + 1]; q++) {
      const int a = id[q]; const double *x = V + (i64)q * PS; int w = a >> 6;
      for (uint64_t left = bits[w] & (~(uint64_t)0 << (a & 63));; left = bits[w]) {
        for (; left; left &= left - 1) {
          const int b = 64 * w + lowest(left); const i64 h = pairOf(W, a, b, K::H); K::pair(W.H.p + h * K::H, x, T + (i64)b * K::T);
        }
        if (++w == words) break;
      }
    }
    for (int w = 0; w < words; w++) bits[w] = 0;
  }
}
#define MG_PICK(f, L, ...) do { if ((L)->bs == 1) { if ((L)->A.wide) f<double, 1, 1>(__VA_ARGS__); else f<float, 1, 1>(__VA_ARGS__); } \
  else if ((L)->nk == 3) { if ((L)->A.wide) f<double, 3, 3>(__VA_ARGS__); else f<float, 3, 3>(__VA_ARGS__); } else { if ((L)->A.wide) f<double, 3, 6>(__VA_ARGS__); else f<float, 3, 6>(__VA_ARGS__); } } while (0)
void smooth(const SmoothJob &J, Bag &W, i64 u0, i64 u1) { MG_PICK(smoothT, J.L, J, W, u0, u1); }
template <int BS, int NK> void tripleOf(const TripleJob &J, Bag &W, i64 r0, i64 r1) { if (J.L->C.cp) tripleT<FromPairs<BS, NK>, BS, NK>(J, W, r0, r1); else if (J.L->A.wide) tripleT<FromEll<double, BS>, BS, NK>(J, W, r0, r1); else tripleT<FromEll<float, BS>, BS, NK>(J, W, r0, r1); }
void triple(const TripleJob &J, Bag &W, i64 r0, i64 r1) { if (J.L->bs == 1) tripleOf<1, 1>(J, W, r0, r1); else if (J.L->nk == 3) tripleOf<3, 3>(J, W, r0, r1); else tripleOf<3, 6>(J, W, r0, r1); }
/* sum number s of the bag as a plain nk x nk matrix */
template <int BS, int NK> void plainT(const Bag &W, i64 s, double *v) { const double *h = W.H.p + s * Block<BS, NK>::H; for (int i = 0; i < NK; i++) for (int j = 0; j < NK; j++) v[i * NK + j] = h[Block<BS, NK>::inH(i, j)]; }
void plain(int nk, const Bag &W, i64 s, double *v) { if (nk == 6) plainT<3, 6>(W, s, v); else if (nk == 3) plainT<3, 3>(W, s, v); else plainT<1, 1>(W, s, v); }
void narrow(const double *a, float *b, i64 n) { i64 i = 0; for (; i + 4 <= n; i += 4) st4(b + i, ld4(a + i)); for (; i < n; i++) b[i] = (float)a[i]; }
}  // namespace MSPACE
const MgKern MTABLE = {MSPACE::mulK, MSPACE::relax, MSPACE::fine, MSPACE::pull, MSPACE::smooth, MSPACE::triple, MSPACE::plain, MSPACE::narrow};
}  // namespace cw
#undef MG_PICK
