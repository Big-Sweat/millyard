/* Shared by both modules: vector sine and cosine of two doubles at once. Good to about 1e-15 for angles up to a million radians.
   Angle cut to within pi/4 with pi/2 in three parts, then the usual minimax polynomials (coefficients as in S. L. Moshier's Cephes library). */
#include <wasm_simd128.h>
#define EX(n) __attribute__((export_name(#n)))
typedef unsigned int u32;
typedef v128_t V2;
#define D2 wasm_f64x2_splat
#define L2 wasm_v128_load
#define S2 wasm_v128_store
#define A2(a, b) wasm_f64x2_add(a, b)
#define B2(a, b) wasm_f64x2_sub(a, b)
#define M2(a, b) wasm_f64x2_mul(a, b)
void *memset(void *d, int c, unsigned long n) { return __builtin_memset(d, c, n); }
void *memcpy(void *d, const void *s, unsigned long n) { return __builtin_memcpy(d, s, n); }
static inline void sincos2(V2 x, V2 *s, V2 *c) {
  V2 n = wasm_f64x2_nearest(M2(x, D2(0.63661977236758134308))), r = B2(B2(B2(x, M2(n, D2(1.57079625129699707031))), M2(n, D2(7.54978941586159635335e-8))), M2(n, D2(5.39030285815811905290e-15))), z = M2(r, r);
  V2 p = A2(M2(D2(1.58962301576546568060e-10), z), D2(-2.50507477628578072866e-8)); p = A2(M2(p, z), D2(2.75573136213857245213e-6)); p = A2(M2(p, z), D2(-1.98412698295895385996e-4)); p = A2(M2(p, z), D2(8.33333333332211858878e-3)); p = A2(M2(p, z), D2(-1.66666666666666307295e-1)); p = A2(M2(M2(p, z), r), r);
  V2 q = A2(M2(D2(-1.13585365213876817300e-11), z), D2(2.08757008419747316778e-9)); q = A2(M2(q, z), D2(-2.75573141792967388112e-7)); q = A2(M2(q, z), D2(2.48015872888517045348e-5)); q = A2(M2(q, z), D2(-1.38888888888730564116e-3)); q = A2(M2(q, z), D2(4.16666666666665929218e-2)); q = A2(B2(D2(1), M2(z, D2(0.5))), M2(M2(q, z), z));
  /* quarter turns: odd ones swap the two, and the signs follow */
  V2 i = wasm_i64x2_extend_low_i32x4(wasm_i32x4_trunc_sat_f64x2_zero(n)), odd = wasm_i64x2_neg(wasm_v128_and(i, wasm_i64x2_const(1, 1)));
  V2 ss = wasm_i64x2_shl(wasm_v128_and(i, wasm_i64x2_const(2, 2)), 62), cs = wasm_i64x2_shl(wasm_v128_and(wasm_i64x2_add(i, wasm_i64x2_const(1, 1)), wasm_i64x2_const(2, 2)), 62);
  *s = wasm_v128_xor(wasm_v128_bitselect(q, p, odd), ss); *c = wasm_v128_xor(wasm_v128_bitselect(p, q, odd), cs);
}
