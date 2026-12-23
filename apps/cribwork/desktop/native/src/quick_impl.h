/* the Quick solver of src/quick.c on all cores. Included by quick.cpp (every computer) and quick_avx2.cpp (AVX2 + FMA), which name the space QSPACE.
   Products with the stiffness work on tiles of cell rows in four colours, so no two threads ever add to the same node; the tiles and all
   sums are cut the same way whatever the number of threads, so an answer is repeatable. */
#include "sim.h"
#include "bind.h"
#if defined(K_AVX2)
#include <immintrin.h>
#define QW 8
typedef __m256 F8v;
#define VOP(name, avx, neon, sse, o) CW_INL F8v name(F8v a, F8v b) { return avx(a, b); }
#define VLOAD(p) _mm256_loadu_ps(p)
#define VSTORE(p, a) _mm256_storeu_ps(p, a)
#define VSET(a) _mm256_set1_ps(a)
#elif defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#define QW 4
typedef float32x4_t F8v;
#define VOP(name, avx, neon, sse, o) CW_INL F8v name(F8v a, F8v b) { return neon(a, b); }
#define VLOAD(p) vld1q_f32(p)
#define VSTORE(p, a) vst1q_f32(p, a)
#define VSET(a) vdupq_n_f32(a)
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#define QW 4
typedef __m128 F8v;
#define VOP(name, avx, neon, sse, o) CW_INL F8v name(F8v a, F8v b) { return sse(a, b); }
#define VLOAD(p) _mm_loadu_ps(p)
#define VSTORE(p, a) _mm_storeu_ps(p, a)
#define VSET(a) _mm_set1_ps(a)
#else
#define QW 4
struct F8v { float f[4]; };
#define VOP(name, avx, neon, sse, o) inline F8v name(F8v a, F8v b) { F8v r; for (int i = 0; i < 4; i++) r.f[i] = a.f[i] o b.f[i]; return r; }
inline F8v VLOAD(const float *p) { F8v r; std::memcpy(&r, p, 16); return r; }
inline void VSTORE(float *p, F8v a) { std::memcpy(p, &a, 16); }
inline F8v VSET(float a) { F8v r = {{a, a, a, a}}; return r; }
#endif
#if defined(_MSC_VER) && !defined(__clang__)
#define __attribute__(x)
#define __builtin_sqrtf sqrtf
#define __builtin_sqrt sqrt
#define __builtin_fabsf fabsf
#define __builtin_fabs fabs
#define __builtin_floorf floorf
#define __builtin_memset memset
#define __builtin_memcpy memcpy
#define __builtin_popcount cw::QSPACE::bits
#endif
#define CW_NATIVE 1
#define restrict __restrict
#define API(name) name
#define INL CW_INL
#define NOINL
#define ADDR(T, v) reinterpret_cast<T>(this->at<unsigned char>((u32)(v)))
#define HANDLE(p) this->handle(p)
#define LOOP(i, n) chunks(n, 8192, [&](i64 a_, i64 b_) { for (i32 i = (i32)a_; i < (i32)b_; i++) {
#define LOOP_END } });
#define PIECES(i, a, n, step) par(((i64)(n) - (a) + (step) - 1) / (step), [&](i64 c_) { const i32 i = (i32)((a) + c_ * (step));
#define PIECES_END });
#define POINTS(i, n) chunks(n, 32, [&](i64 a_, i64 b_) { for (i32 i = (i32)a_; i < (i32)b_; i++)
#define POINTS_END });
#define LAYERS(k, n) for (i32 odd_ = 0; odd_ < 2; odd_++) par((n - odd_ + 1) / 2, [&](i64 c_) { const i32 k = (i32)(2 * c_ + odd_);
#define LAYERS_END });
#define OWN_LIST Arr<i32> own_; own_.size(nprims + 1); i32 *blkList = own_.p; i32 lastB = -1, nl = 0; (void)lastB; (void)nl;
#define FLAT(a) (&(a)[0][0])
#define NEAR_CELL
#define OWN_CUTS(k) i32 at_ = cutAt[k]; const i32 slab_ = k;
#define PUT_CUT(q, f) do { ncut_cell[at_] = q; ncut_oct[at_++] = octants(f); cutN[slab_]++; } while (0)
#define CELL_FIT(sl, cc)
#define FIND(x) rootOf(par, x)
#define KH(c, p, e, r) modes(K, c, p, e, r)
#define CU(v) cubed(v)
#define v128_t F8v
#define tb rows().t                /* the scratch rows of this thread */
#define pb rows().p
#define qb rows().q
#define wasm_v128_load(p) VLOAD(p)
#define wasm_v128_store(p, a) VSTORE(p, a)
#define wasm_f32x4_splat(a) VSET(a)
#define wasm_f32x4_const(a, b, c, d) VSET(a)
#define wasm_f32x4_add vadd_
#define wasm_f32x4_sub vsub_
#define wasm_f32x4_mul vmul_
namespace cw {
namespace QSPACE {
namespace {
typedef float f32; typedef double f64; typedef int i32; typedef unsigned char u8; typedef unsigned int u32; typedef unsigned long long u64;
VOP(vadd_, _mm256_add_ps, vaddq_f32, _mm_add_ps, +) VOP(vsub_, _mm256_sub_ps, vsubq_f32, _mm_sub_ps, -) VOP(vmul_, _mm256_mul_ps, vmulq_f32, _mm_mul_ps, *)
inline int bits(unsigned v) { int n = 0; for (; v; v &= v - 1) n++; return n; }
inline int rootOf(const int *par, int q) { while (par[q] != q) q = par[q]; return q; }
CW_INL f64 cubed(f64 v) { return v > 0 ? v * v * v : 0; }
inline f64 modes(const f64 (*K)[33], int c, int p, int e, int r) { f64 s = 0; for (int a = 0; a < 8; a++) for (int b = 0; b < 8; b++) s += (bits(p & ~a) & 1 ? -1. : 1.) * K[c * 8 + a][e * 8 + b] * (bits(r & ~b) & 1 ? -1. : 1.); return s / 64; }
enum { ROW = 2064 + 16 };
struct Rows { alignas(64) f32 t[12][ROW], p[12][ROW], q[12][ROW], one[ROW]; };
inline Rows &rows() { thread_local Rows r; return r; }
struct Tiles { i32 bj, bk, nj, nk; i32 *at, *cell; };

struct Quick : Sim {
  u32 top = 0, oom = 0; Tiles tl[12]; Arr<i32> cutAt, cutN;
  Any alloc(u64 n) {
    if (!top) top = 1024;
    const u64 want = (u64)top + ((n + 63) & ~15ull);
    if (want > 4294000000ull || (want > have && !grow(who, want))) { oom = 1; throw Oom(); }
    void *p = base + top; top = (u32)want; return Any{p};
  }
  Any zalloc(u64 n) { Any a = alloc(n); std::memset(a.p, 0, (size_t)n); return a; }
  void open() {}
  void failed() { oom = 1; }

#pragma push_macro("static")
#define static
#include "../../../src/quick.c"
#pragma pop_macro("static")
#undef LD
#undef L1
#undef ADD
#undef SUB
#undef MUL

  static u64 octants(const f32 *f) { u64 o = 0; for (int i = 0; i < 8; i++) { i32 v = (i32)(f[i] * 255.f + .5f); v = v < 0 ? 0 : v > 255 ? 255 : v; o |= (u64)v << (8 * i); } return o; }
  /* cut cells found by layers and then closed up, so the list has the order of one pass */
  i32 countNear(Level *L) {
    const i64 m = (i64)L->nx * L->ny; cutAt.size(L->nz + 1); cutN.size(L->nz + 1);
    par(L->nz, [&](i64 k) { const f32 *f = L->fill + k * m; i32 c = 0; for (i64 i = 0; i < m; i++) c += f[i] == .5f; cutN[k] = c; });
    i32 s = 0; for (i32 k = 0; k < L->nz; k++) { cutAt[k] = s; s += cutN[k]; cutN[k] = 0; } return s;
  }
  void packCuts(Level *L) { i32 n = 0; for (i32 k = 0; k < L->nz; k++) { if (n != cutAt[k]) { std::memmove(ncut_cell + n, ncut_cell + cutAt[k], (size_t)cutN[k] * 4); std::memmove(ncut_oct + n, ncut_oct + cutAt[k], (size_t)cutN[k] * 8); } n += cutN[k]; } ncutN = n; }

  void halve(Level *F, Level *L) { /* coarsen() by layers */
    const i32 nx = L->nx, ny = L->ny, nz = L->nz; Arr<i32> at; at.size(nz + 1);
    auto layer = [&](i32 k, bool put) {
      i32 n = 0;
      for (i32 j = 0; j < ny; j++) for (i32 i = 0; i < nx; i++) {
        f32 f[8], s = 0; const i32 q = i + nx * (j + ny * k); if (put && !(L->fill[q] > 0 && L->fill[q] < .9999f)) continue;
        for (int o = 0; o < 8; o++) { const i32 a = 2 * i + (o & 1), b = 2 * j + (o >> 1 & 1), c = 2 * k + (o >> 2); f[o] = a < F->nx && b < F->ny && c < F->nz ? F->fill[a + F->nx * (b + F->ny * c)] : 0; s += f[o]; }
        s *= .125f; if (put) { ncut_cell[at[k] + n] = q; ncut_oct[at[k] + n] = octants(f); n++; } else { L->fill[q] = s; if (s > 0 && s < .9999f) n++; }
      }
      return n;
    };
    par(nz, [&](i64 k) { at[k + 1] = layer((i32)k, false); }); at[0] = 0; for (i32 k = 0; k < nz; k++) at[k + 1] += at[k];
    ncutN = at[nz]; ncut_cell = alloc((u64)(ncutN + 1) * 4); ncut_oct = alloc((u64)(ncutN + 1) * 8);
    par(nz, [&](i64 k) { layer((i32)k, true); });
  }

  /* ---------- products ---------- */
  void tiles(Level *L) {
    Tiles &t = tl[L - LV]; const i32 ny = L->ny, nz = L->nz, nx = L->nx; i32 b = (i32)(std::sqrt((f64)ny * nz / 200) + .5); b = b < 2 ? 2 : b > 8 ? 8 : b;
    t.bj = t.bk = b; t.nj = (ny + b - 1) / b; t.nk = (nz + b - 1) / b; const i32 n = t.nj * t.nk; t.at = alloc((u64)(n + 2) * 4); t.cell = alloc((u64)(L->nd + 1) * 4); std::memset(t.at, 0, (size_t)(n + 2) * 4);
    auto of = [&](i32 e) { const i32 c = L->dc[e]; return c / nx % ny / b + t.nj * (c / nx / ny / b); };
    for (i32 e = 0; e < L->nd; e++) t.at[of(e) + 2]++;
    for (i32 i = 0; i < n; i++) t.at[i + 2] += t.at[i + 1];
    for (i32 e = 0; e < L->nd; e++) t.cell[t.at[of(e) + 1]++] = e;
  }
  CW_INL void level8(f32 *u) { for (int c = 0; c < NC; c++, u += 8) { f32 s = 0; for (int i = 0; i < 8; i++) s += u[i]; s *= .125f; for (int i = 0; i < 8; i++) u[i] -= s; } }
  template <int M> static CW_INL void dense(const f32 *K, const f32 *x, f32 *y) { for (int i = 0; i < M; i++) y[i] = 0; for (int j = 0; j < M; j++, K += M) { const f32 s = x[j]; for (int i = 0; i < M; i++) y[i] += s * K[i]; } }
  static CW_INL void dense24(const f32 *K, const f32 *x, f32 *y) { dense<24>(K, x, y); }
  static CW_INL void dense8(const f32 *K, const f32 *x, f32 *y) { dense<8>(K, x, y); }
  void applyTile(Level *L, const f32 *x, f32 *y, i32 J, i32 K_) {
    const Tiles &tt = tl[L - LV]; const i32 N = L->N, ny = L->ny, nz = L->nz;
    for (i32 k = K_ * tt.bk, k1 = MIN(nz, k + tt.bk); k < k1; k++) for (i32 j = J * tt.bj, j1 = MIN(ny, j + tt.bj); j < j1; j++) {
      const i32 r = j + ny * k, a = L->c0[r], n = L->c1[r] - a; if (n <= 0) continue; ROWS(L, j, k);
      for (int c = 0; c < NC; c++) { const f32 *X = x + (u64)c * N + a; toRows(n, X + ra, X + rb, X + rc, X + rd, tb[4 * c], tb[4 * c + 1], tb[4 * c + 2], tb[4 * c + 3]); }
      if (NC == 3) cellsRow3(n, L->w + (u64)r * L->ws + a, L->s); else cellsRow1(n, L->w + (u64)r * L->ws + a, L->s);
      for (int c = 0; c < NC; c++) { f32 *Y = y + (u64)c * N + a; fromRows(n, c, Y + ra, Y + rb, Y + rc, Y + rd); }
    }
    alignas(32) f32 u[24], v[24]; const i32 id = J + tt.nj * K_, m = NC * 8;
    for (i32 q = tt.at[id]; q < tt.at[id + 1]; q++) {
      const i32 e = tt.cell[q]; const i32 *n = L->dn + 4 * e;
      for (int c = 0; c < NC; c++) { const f32 *X = x + (u64)c * N; for (int r = 0; r < 4; r++) { u[8 * c + 2 * r] = X[n[r]]; u[8 * c + 2 * r + 1] = X[n[r] + 1]; } }
      const f32 *Km = L->mat + (u64)L->dm[e] * m * m; const bool inner = !L->held[e];
      if (inner) level8(u);
      if (NC == 3) dense24(Km, u, v); else dense8(Km, u, v);
      if (inner) level8(v);
      for (int c = 0; c < NC; c++) { f32 *Y = y + (u64)c * N; for (int r = 0; r < 4; r++) { Y[n[r]] += v[8 * c + 2 * r]; Y[n[r] + 1] += v[8 * c + 2 * r + 1]; } }
    }
  }
  void apply(Level *L, const f32 *x, f32 *y) {
    const Tiles &t = tl[L - LV]; const i64 all = (i64)L->N * NC; const bool small = all < 24000;
    if (small) std::memset(y, 0, (size_t)all * 4); else chunks(all, 1 << 15, [&](i64 a, i64 b) { std::memset(y + a, 0, (size_t)(b - a) * 4); });
    for (int c = 0; c < 4; c++) {
      const i32 cj = c & 1, ck = c >> 1, mj = (t.nj - cj + 1) / 2, mk = (t.nk - ck + 1) / 2; if (mj <= 0 || mk <= 0) continue;
      auto f = [&](i64 q) { applyTile(L, x, y, (i32)(q % mj) * 2 + cj, (i32)(q / mj) * 2 + ck); };
      if (small) for (i64 q = 0; q < (i64)mj * mk; q++) f(q); else par((i64)mj * mk, f);
    }
    if (L->sig != 0) for (int c = 0; c < NC; c++) { const f32 *X = x + (u64)c * L->N, *Ms = L->mass; f32 *Y = y + (u64)c * L->N; const f32 s = L->sig; LOOP(i, L->N) Y[i] += s * Ms[i] * X[i]; LOOP_END }
  }
  static f64 dotPart(const f32 *restrict a, const f32 *restrict b, i64 n) { f64 s = 0; for (i64 i = 0; i < n; i += 512) { f32 t = 0; const i64 e = MIN(n, i + 512); for (i64 j = i; j < e; j++) t += a[j] * b[j]; s += t; } return s; }
  static f64 dot(const f32 *a, const f32 *b, i32 n) {
    const i64 g = 16384, m = ((i64)n + g - 1) / g; if (m < 2) return dotPart(a, b, n);
    Arr<f64> s; s.size(m); chunks(n, g, [&](i64 i, i64 e) { s[i / g] = dotPart(a + i, b + i, e - i); }); f64 t = 0; for (i64 i = 0; i < m; i++) t += s[i]; return t;
  }

  /* ---------- between grids ---------- */
  void prolong(Level *C, Level *F, const f32 *xc, f32 *xf) {
    const i32 mk = F->nz + 1; const bool small = (i64)F->N * NC < 24000;
    auto f = [&](i64 q) {
      const int c = (int)(q / mk); const i32 k = (i32)(q % mk); f32 *restrict t = rows().one;
      for (i32 j = 0; j <= F->ny; j++) {
        const i32 r = j + F->my * k, a = F->r0[r], b = F->r1[r]; if (a >= b) continue;
        const i32 lo = a >> 1, hi = (b >> 1) + 1; for (i32 I = lo; I <= hi; I++) t[I] = 0;
        for (int s = 0; s < 4; s++) { const i32 J = (j >> 1) + (s & 1), K_ = (k >> 1) + (s >> 1); if (((s & 1) && !(j & 1)) || ((s >> 1) && !(k & 1))) continue;
          const f32 w = (j & 1 ? .5f : 1) * (k & 1 ? .5f : 1); const i32 R = J + C->my * K_, p = MAX(lo, C->r0[R]), e = MIN(hi + 1, C->r1[R]); const f32 *restrict X = xc + (u64)c * C->N + C->row[R]; for (i32 I = p; I < e; I++) t[I] += w * X[I]; }
        f32 *restrict Y = xf + (u64)c * F->N + F->row[r];
        for (i32 i = (a + 1) & ~1; i < b; i += 2) Y[i] += t[i >> 1];
        for (i32 i = a | 1; i < b; i += 2) Y[i] += .5f * (t[i >> 1] + t[(i >> 1) + 1]);
      }
    };
    if (small) for (i64 q = 0; q < (i64)mk * NC; q++) f(q); else par((i64)mk * NC, f);
  }
  /* each coarse row collects from the up to nine fine rows around it */
  void restrict_(Level *F, Level *C, const f32 *rf, f32 *bc) {
    const i32 mk = C->nz + 1; const bool small = (i64)F->N * NC < 24000;
    auto f = [&](i64 q) {
      const int c = (int)(q / mk); const i32 K_ = (i32)(q % mk); f32 *restrict t = rows().one;
      for (i32 J = 0; J <= C->ny; J++) {
        const i32 R = J + C->my * K_, A = C->r0[R], B = C->r1[R]; if (A >= B) continue; f32 *restrict X = bc + (u64)c * C->N + C->row[R]; for (i32 I = A; I < B; I++) X[I] = 0;
        for (i32 k = MAX(0, 2 * K_ - 1); k <= MIN(F->nz, 2 * K_ + 1); k++) for (i32 j = MAX(0, 2 * J - 1); j <= MIN(F->ny, 2 * J + 1); j++) {
          const i32 r = j + F->my * k, a = F->r0[r], b = F->r1[r]; if (a >= b) continue;
          const i32 lo = a >> 1, hi = (b >> 1) + 1; for (i32 I = lo; I <= hi; I++) t[I] = 0; const f32 *restrict Y = rf + (u64)c * F->N + F->row[r];
          for (i32 i = (a + 1) & ~1; i < b; i += 2) t[i >> 1] += Y[i];
          for (i32 i = a | 1; i < b; i += 2) { const f32 v = .5f * Y[i]; t[i >> 1] += v; t[(i >> 1) + 1] += v; }
          const f32 w = (j & 1 ? .5f : 1) * (k & 1 ? .5f : 1); for (i32 I = MAX(lo, A), e = MIN(hi + 1, B); I < e; I++) X[I] += w * t[I];
        }
      }
    };
    if (small) for (i64 q = 0; q < (i64)mk * NC; q++) f(q); else par((i64)mk * NC, f);
  }

  /* ---------- stress: the cells any point will need, worked out before the points run side by side ---------- */
  void fitCells(Level *L, const f32 *x, const f32 *P, i32 np, const f32 *VN) {
    const i32 nx = L->nx, ny = L->ny, nz = L->nz, nc = nx * ny * nz; const f32 h[3] = {gw.h[0] * L->h, gw.h[1] * L->h, gw.h[2] * L->h}, zero[3] = {0, 0, 0}; const f32 wt = .25f / (rad * rad), wn = .25f / (depth * depth);
    std::atomic<i32> *mark = reinterpret_cast<std::atomic<i32> *>(csSlot); static_assert(sizeof(std::atomic<i32>) == 4, "plain atomics");
    chunks(np, 64, [&](i64 a_, i64 b_) { for (i64 ip = a_; ip < b_; ip++) {
      const f32 *pw = P + 3 * ip, *nq = VN ? VN + 9 * ip : zero; f32 q[3], g[3]; i32 ic[3]; if (cellOf(L, pw, nq, q, ic) < 0) continue; for (int d = 0; d < 3; d++) g[d] = (pw[d] - gw.o[d]) / h[d];
      for (i32 dk = -2; dk <= 2; dk++) for (i32 dj = -2; dj <= 2; dj++) for (i32 di = -2; di <= 2; di++) {
        const i32 a = ic[0] + di, b = ic[1] + dj, e = ic[2] + dk; if (a < 0 || b < 0 || e < 0 || a >= nx || b >= ny || e >= nz) continue;
        const f32 y[3] = {a + .5f - g[0], b + .5f - g[1], e + .5f - g[2]}, yn = DOT(y, nq), r2 = (DOT(y, y) - yn * yn) * wt + yn * yn * wn; if (r2 > 1.0001f) continue;
        const i32 cc = a + nx * (b + ny * e); if (L->fill[cc] < .12f) continue; if (mark[cc].load(std::memory_order_relaxed) == -1) mark[cc].store(-2, std::memory_order_relaxed);
      } } });
    csN = 0; for (i32 i = 0; i < nc; i++) if (csSlot[i] == -2) csSlot[i] = csN++;
    i32 *who_ = alloc((u64)csN * 4 + 4); for (i32 i = 0; i < nc; i++) if (csSlot[i] >= 0) who_[csSlot[i]] = i;
    cs = alloc((u64)csN * 96 + 64);
    chunks(csN, 64, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) cellStress(L, x, who_[i], cs + 24 * i); });
  }

  /* ---------- block search ---------- */
  void gram(Level *L, const f32 *A, i32 na, const f32 *B, i32 nb, int mass, int sym, f64 *G, i32 ld) {
    const i32 N = L->N; const u64 st = (u64)N * NC + 16; const i64 Q = 256, g = (MAX((i64)4096, (i64)N / 24) + Q - 1) / Q * Q, m = (N + g - 1) / g; Arr<f64> part; part.size(m * NC * na * nb);
    par(m * NC, [&](i64 q) {
      const u64 c = (u64)(q / m); const i64 from = q % m * g, to = MIN((i64)N, from + g); f64 *S = &part[q * na * nb]; f32 t[256]; for (i32 i = 0; i < na * nb; i++) S[i] = 0;
      for (i64 o = from; o < to; o += Q) { const i64 e = MIN(Q, to - o); const u64 at = c * N + o; const f32 *restrict w = L->mass + o;
        for (i32 i = 0; i < na; i++) { const f32 *restrict p = A + i * st + at; const f32 *u = p; if (mass) { for (i64 k = 0; k < e; k++) t[k] = p[k] * w[k]; u = t; }
          for (i32 j = sym ? i : 0; j < nb; j++) { const f32 *restrict r = B + j * st + at; f32 s = 0; for (i64 k = 0; k < e; k++) s += u[k] * r[k]; S[i * nb + j] += s; } } }
    });
    for (i32 i = 0; i < na; i++) for (i32 j = 0; j < nb; j++) { f64 s = 0; for (i64 q = 0; q < m * NC; q++) s += part[q * na * nb + i * nb + j]; G[i * ld + j] = s; }
    if (sym) for (i32 i = 0; i < na; i++) for (i32 j = 0; j < i; j++) G[i * ld + j] = G[j * ld + i];
  }
  void combine(f32 *start, u64 st, i32 n, i32 ns, i32 nout, const f64 *C) {
    chunks(n, 4096, [&](i64 a0, i64 a1) { f32 tmp[3 * MB][256];
      for (i64 a = a0; a < a1; a += 256) { const i64 e = MIN((i64)256, a1 - a);
        for (i32 o = 0; o < nout; o++) { f32 *restrict t = tmp[o]; for (i64 i = 0; i < e; i++) t[i] = 0; for (i32 s = 0; s < ns; s++) { const f32 c = (f32)C[s * nout + o]; if (c == 0) continue; const f32 *restrict p = start + s * st + a; for (i64 i = 0; i < e; i++) t[i] += c * p[i]; } }
        for (i32 o = 0; o < nout; o++) { f32 *restrict p = start + o * st + a; const f32 *restrict t = tmp[o]; for (i64 i = 0; i < e; i++) p[i] = t[i]; } }
    });
  }
};
#define E(n) {#n, Bind<&Quick::n>::call},
const Entry list[] = {
  E(q_alloc) E(q_mark) E(q_rewind) E(q_oom) E(q_prims) E(q_eval) E(q_surf) E(q_surfVol) E(q_surfArea) E(q_surfPtr) E(q_surfN) E(q_bcSize) E(q_samples) E(q_grid) E(q_fill) E(q_build) E(q_levels) E(q_info) E(q_ptr) E(q_tune)
  E(q_load) E(q_expand) E(q_scaleLoad) E(q_cgStart) E(q_cgRun) E(q_cgIts) E(q_cgHist) E(q_cgEnd) E(q_up) E(q_scaleX) E(q_work) E(q_bench) E(q_benchV) E(q_warm) E(q_dump) E(q_reaction) E(q_fitRadius) E(q_sample) E(q_flux) E(q_energy) E(q_pieces)
  E(q_cellAt) E(q_sampleCell) E(q_sampleBc) E(q_evStart) E(q_evSeed) E(q_evRun) E(q_evLam) E(q_evIts) E(q_evVec) E(q_evUp)};
#undef E
}  // namespace
}  // namespace QSPACE
napi_value QSPACE_NEW(napi_env env, napi_callback_info info) { return create<QSPACE::Quick>(env, info, QSPACE::list, sizeof QSPACE::list / sizeof *QSPACE::list); }
}  // namespace cw
