/* two doubles, with the operators clang gives its vector type: src/explicit.c is written with those */
#pragma once
#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#define VX(neon, sse, plain) neon
typedef float64x2_t V2raw;
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#define VX(neon, sse, plain) sse
typedef __m128d V2raw;
#else
struct V2raw { double a, b; };
#define VX(neon, sse, plain) plain
#endif
namespace cw {
namespace {
typedef long long ll;
struct M {
#if defined(__aarch64__) || defined(_M_ARM64)
  uint64x2_t v; M(uint64x2_t a) : v(a) {} M(ll a, ll b) : v(vcombine_u64(vcreate_u64((uint64_t)a), vcreate_u64((uint64_t)b))) {}
#elif defined(__SSE2__) || defined(_M_X64)
  __m128d v; M(__m128d a) : v(a) {} M(ll a, ll b) : v(_mm_castsi128_pd(_mm_set_epi64x(b, a))) {}
#else
  ll v[2]; M(ll a, ll b) { v[0] = a; v[1] = b; }
#endif
  M() = default;
  ll operator[](int i) const { ll t[2]; std::memcpy(t, &v, 16); return t[i]; }
};
struct V {
  V2raw v;
  V() = default;
  CW_INL V(V2raw a) : v(a) {}
  CW_INL V(double a, double b) : v(VX(vsetq_lane_f64(b, vdupq_n_f64(a), 1), _mm_set_pd(b, a), (V2raw{a, b}))) {}
  CW_INL double &operator[](int i) { return reinterpret_cast<double *>(this)[i]; }
  CW_INL double operator[](int i) const { return reinterpret_cast<const double *>(this)[i]; }
};
CW_INL V vset(double a) { return VX(vdupq_n_f64(a), _mm_set1_pd(a), (V2raw{a, a})); }
#define OP(o, neon, sse) \
  CW_INL V operator o(V a, V b) { return VX(neon(a.v, b.v), sse(a.v, b.v), (V2raw{a.v.a o b.v.a, a.v.b o b.v.b})); } \
  CW_INL V operator o(V a, double b) { return a o vset(b); } \
  CW_INL V operator o(double a, V b) { return vset(a) o b; } \
  CW_INL V &operator o##=(V &a, V b) { return a = a o b; } \
  CW_INL V &operator o##=(V &a, double b) { return a = a o vset(b); }
OP(+, vaddq_f64, _mm_add_pd) OP(-, vsubq_f64, _mm_sub_pd) OP(*, vmulq_f64, _mm_mul_pd) OP(/, vdivq_f64, _mm_div_pd)
#undef OP
CW_INL V operator-(V a) { return VX(vnegq_f64(a.v), _mm_xor_pd(a.v, _mm_set1_pd(-0.0)), (V2raw{-a.v.a, -a.v.b})); }
#define CMP(o, neon, sse) \
  CW_INL M operator o(V a, V b) { return VX(M(neon(a.v, b.v)), M(sse(a.v, b.v)), M(-(ll)(a.v.a o b.v.a), -(ll)(a.v.b o b.v.b))); } \
  CW_INL M operator o(V a, double b) { return a o vset(b); }
CMP(<, vcltq_f64, _mm_cmplt_pd) CMP(>, vcgtq_f64, _mm_cmpgt_pd) CMP(>=, vcgeq_f64, _mm_cmpge_pd) CMP(==, vceqq_f64, _mm_cmpeq_pd)
#undef CMP
CW_INL M operator|(M a, M b) { return VX(M(vorrq_u64(a.v, b.v)), M(_mm_or_pd(a.v, b.v)), M(a.v[0] | b.v[0], a.v[1] | b.v[1])); }
CW_INL M operator&(M a, M b) { return VX(M(vandq_u64(a.v, b.v)), M(_mm_and_pd(a.v, b.v)), M(a.v[0] & b.v[0], a.v[1] & b.v[1])); }
CW_INL M operator!(M a) { return VX(M(vreinterpretq_u64_u32(vmvnq_u32(vreinterpretq_u32_u64(a.v)))), M(_mm_xor_pd(a.v, _mm_castsi128_pd(_mm_set1_epi32(-1)))), M(~a.v[0], ~a.v[1])); }
CW_INL M &operator|=(M &a, M b) { return a = a | b; }
CW_INL V sel(M m, V a, V b) { return VX(vbslq_f64(m.v, a.v, b.v), _mm_or_pd(_mm_and_pd(m.v, a.v), _mm_andnot_pd(m.v, b.v)), (V2raw{m.v[0] ? a.v.a : b.v.a, m.v[1] ? a.v.b : b.v.b})); }
CW_INL int any(M m) { return VX((vgetq_lane_u64(m.v, 0) | vgetq_lane_u64(m.v, 1)) != 0, _mm_movemask_pd(m.v), (m.v[0] | m.v[1]) != 0); }
CW_INL V vsqrt(V a) { return VX(vsqrtq_f64(a.v), _mm_sqrt_pd(a.v), (V2raw{std::sqrt(a.v.a), std::sqrt(a.v.b)})); }
CW_INL V vabs(V a) { return VX(vabsq_f64(a.v), _mm_andnot_pd(_mm_set1_pd(-0.0), a.v), (V2raw{std::fabs(a.v.a), std::fabs(a.v.b)})); }
/* the first operand wins unless the second is truly larger (smaller), which settles what happens to a value that is no number */
CW_INL V vmax(V a, V b) { return VX(vbslq_f64(vcltq_f64(a.v, b.v), b.v, a.v), _mm_max_pd(b.v, a.v), (V2raw{a.v.a < b.v.a ? b.v.a : a.v.a, a.v.b < b.v.b ? b.v.b : a.v.b})); }
CW_INL V vmin(V a, V b) { return VX(vbslq_f64(vcltq_f64(b.v, a.v), b.v, a.v), _mm_min_pd(b.v, a.v), (V2raw{b.v.a < a.v.a ? b.v.a : a.v.a, b.v.b < a.v.b ? b.v.b : a.v.b})); }
}  // namespace
}  // namespace cw
