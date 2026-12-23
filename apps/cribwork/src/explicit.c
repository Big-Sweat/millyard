/* Cribwork impact kernel: explicit time integration in C, compiled to WebAssembly with SIMD.
   Written for Cribwork from the published methods:
     uniform-gradient hexahedron ............ Flanagan & Belytschko 1981
     assumed-strain hourglass stiffness ..... Belytschko & Bindeman 1993
     averaged nodal pressure tetrahedron .... Bonet & Burton 1998
     one-point shell in a rotating frame .... Belytschko, Lin & Tsay 1984; shear by edge sampling, Dvorkin & Bathe 1984
     finite rotation of stress .............. Hughes & Winget 1980
     rate and heat dependent flow, damage ... Johnson & Cook 1983, 1985; Cowper & Symonds 1957
   js/explicit.js lays the model out in memory, calls run() in slices and reads the arrays back.
   Build: src/build.sh. The desktop app compiles the same file as C++ inside desktop/native/src/explicit.cpp (CW_NATIVE defined),
   which supplies the vector types, the memory and the thread pool behind the few macros below. In the browser they mean the plain loop. */
#ifndef CW_NATIVE
#include <wasm_simd128.h>
typedef double f8;
typedef int i4;
typedef unsigned u4;
typedef unsigned char u1;
typedef double V __attribute__((ext_vector_type(2)));      /* two elements at a time */
typedef long long M __attribute__((ext_vector_type(2)));
#define VL 2
#define EXPORT(n) __attribute__((export_name(#n)))
#define INL static inline __attribute__((always_inline))
#define NOINL static __attribute__((noinline))
#define PTR(T, i) ((T *)(unsigned long)(i))
#define GROUPS                                             /* which element groups a call does: all of them */
#define FIRST(n) 0
#define LAST(n) n
#define SUM(v) g_##v                                       /* totals of a pass */
#define FAILED I[I_ERR] |= 1
#define DEST(c, k) (c)                                     /* where the forces of a corner go: straight to the node */
#define BEAM_END(a, k) a
#define NODES(i, n) for (i4 i = 0; i < n; i++)             /* loops whose turns do not depend on each other */
#define NODES_END
#define SLAVES(k, n) for (i4 k = 0; k < n; k++)
#define SLAVES_END
#define FACES(k, n) for (i4 k = 0; k < n; k++)
#define FACES_END
#define PUSH_PAIR(n, f, s) if (nPairs >= maxPairs) { lost++; continue; } pn[nPairs] = n; ps[nPairs] = f; pd[nPairs] = s; nPairs++
#define ADD_STIFF(s, q, W, raw) kNow[s] += raw; for (i4 i = 0; i < 4; i++) kNow[q[i]] += raw * W[i] * W[i]
#define ADD_PUSH(s, q, W, F) for (i4 j = 0; j < 3; j++) { fc[3 * s + j] += F[j]; for (i4 i = 0; i < 4; i++) fc[3 * q[i] + j] -= W[i] * F[j]; }
#define ADD_PAIR(pa, pb, F) if (pa != pb) for (i4 j = 0; j < 3; j++) { pf[3 * pa + j] += F[j] * dt; pf[3 * pb + j] -= F[j] * dt; }
#define NEAR_WALL(L, n, w)
/* project() for a point well outside a face. Returning here leaves the distance and the normal unset, and rebuild() goes on to use them when the
   search margin is wide (it keeps such pairs, and has to: the node may slide onto the face before the next search). Known fault of the browser
   build: the side a node is taken to be on then depends on whatever the last pair left behind. The desktop build works both out first. */
#define FAR_OUT return 2

/* ---------- small maths, since there is no C library here ---------- */
void *memset(void *d, int c, unsigned long n) { u1 *p = d; while (n--) *p++ = (u1)c; return d; }
void *memcpy(void *d, const void *s, unsigned long n) { u1 *p = d; const u1 *q = s; while (n--) *p++ = *q++; return d; }
INL V sel(M m, V a, V b) { return (V)(((M)a & m) | ((M)b & ~m)); }
INL int any(M m) { return wasm_v128_any_true((v128_t)m); }
INL V vsqrt(V a) { return (V)wasm_f64x2_sqrt((v128_t)a); }
INL V vmax(V a, V b) { return (V)wasm_f64x2_pmax((v128_t)a, (v128_t)b); }
INL V vmin(V a, V b) { return (V)wasm_f64x2_pmin((v128_t)a, (v128_t)b); }
INL V vabs(V a) { return (V)wasm_f64x2_abs((v128_t)a); }
INL V vset(f8 a) { V r = {a, a}; return r; }
#endif
INL f8 sq(f8 a) { return a * a; }
INL f8 dsqrt(f8 a) { return __builtin_sqrt(a); }
INL f8 dabs_(f8 a) { return __builtin_fabs(a); }
INL f8 dmax(f8 a, f8 b) { return a > b ? a : b; }
INL f8 dmin(f8 a, f8 b) { return a < b ? a : b; }
NOINL f8 mlog(f8 x) {
  if (!(x > 0)) return -700;
  union { f8 d; unsigned long long u; } c = {x};
  i4 e = (i4)(c.u >> 52) - 1023;
  c.u = (c.u & 0xfffffffffffffULL) | 0x3ff0000000000000ULL;
  if (c.d > 1.4142135623730951) { c.d *= 0.5; e++; }
  f8 s = (c.d - 1) / (c.d + 1), z = s * s;
  f8 p = 1.0 / 15; p = p * z + 1.0 / 13; p = p * z + 1.0 / 11; p = p * z + 1.0 / 9; p = p * z + 1.0 / 7; p = p * z + 0.2; p = p * z + 1.0 / 3; p = p * z + 1;
  return 2 * s * p + e * 0.69314718055994531;
}
NOINL f8 mexp(f8 x) {
  if (x < -700) return 0;
  if (x > 700) x = 700;
  i4 k = (i4)(x * 1.4426950408889634 + (x < 0 ? -0.5 : 0.5));
  f8 r = x - k * 0.69314718055994531, p = 1;
  static const f8 c_[12] = {1.0 / 479001600, 1.0 / 39916800, 1.0 / 3628800, 1.0 / 362880, 1.0 / 40320, 1.0 / 5040, 1.0 / 720, 1.0 / 120, 1.0 / 24, 1.0 / 6, 0.5, 1};
  p = 0;
  for (i4 i = 0; i < 12; i++) p = (p + c_[i]) * r;
  p += 1;
  union { unsigned long long u; f8 d; } c;
  c.u = (unsigned long long)(k + 1023) << 52;
  return p * c.d;
}
INL f8 mpow(f8 a, f8 b) { return a > 0 ? mexp(b * mlog(a)) : 0; }

/* ---------- shared settings: js/explicit.js writes these by position, keep both lists in step ---------- */
enum { I_NN, I_NB, I_BI, I_BD, I_MAT, I_X, I_V, I_FI, I_FC, I_FE, I_MASS, I_MINV, I_W, I_MOM, I_IR, I_IRINV, I_RV, I_ROT, /* 18 */
  I_NODEFLAG, I_NCON, I_CONI, I_CONN, I_NTAB, I_TABP, I_TABN, I_NRB, I_RBI, I_RBD, I_RBN, I_NWALL, I_WALLD, /* 31 */
  I_NLOAD, I_LOADI, I_LOADD, I_NPRESS, I_PRESSI, I_PRESSD, /* 37 */
  I_NTIE, I_TIEI, I_TIED, I_NPT, I_PTI, I_PTD, I_NSPR, I_SPRI, I_SPRD, /* 46 */
  I_NF, I_FN, I_FA, I_FB, I_FPART, I_FT, I_FDEP, I_FST, I_EFP, I_EFL, I_NPART, I_PAIRMU, I_NODEPART, I_NODET, I_PF, /* 61 */
  I_CONTACT, I_MAXPAIR, I_WORK, I_NVA, I_NVB, I_NPR, I_NVP, I_EROSIONS, I_TETNODES, I_NTETN, I_MC, I_ALIVE, I_NELIVE, I_REBUILDS, I_NPAIR, I_ELEMNODE, I_ERR, I_VO, I_NODELIVE, I_REACT, I_COUNT };
enum { D_T, D_DT, D_SAFETY, D_DTFIX, D_C1, D_C2, D_GX, D_GY, D_GZ, D_KE, D_IE, D_HG, D_CE, D_ER, D_WX, D_KN, D_HGC, D_DAMP, D_TETA, D_DTE, D_WG, D_ME, D_FRB, D_CDAMP, D_MU, S_T, S_IE, S_HG, S_CE, S_WX, S_WG, D_COUNT };
#ifndef CW_NATIVE
static i4 I[I_COUNT + 8];
static f8 D[D_COUNT + 8];
#endif
EXPORT(ints) i4 *ints(void) { return I; }
EXPORT(dbls) f8 *dbls(void) { return D; }
EXPORT(counts) i4 counts(void) { return I_COUNT * 1000 + D_COUNT; }
#ifndef CW_NATIVE
extern u1 __heap_base;
static u4 heap;
EXPORT(alloc) void *alloc(u4 bytes) {
  if (!heap) heap = ((u4)(unsigned long)&__heap_base + 63) & ~63u;
  u4 p = heap, end = p + ((bytes + 63) & ~63u), have = (u4)__builtin_wasm_memory_size(0) << 16;
  if (end < p) return 0;
  if (end > have && __builtin_wasm_memory_grow(0, ((end - have) + 65535) >> 16) == (unsigned long)-1) return 0;
  heap = end;
  return PTR(void, p);
}
#endif

/* block record: 20 ints */
enum { B_TYPE, B_NE, B_CONN, B_HIST, B_NH, B_MAT, B_ALIVE, B_ME, B_V0, B_PART, B_NIP, B_E0, B_FREE, B_SEC, B_NFIB, B_FAIL, B_W2, B_NPE, B_SIZE = 20 };
enum { T_HEX1 = 1, T_HEX8 = 2, T_TET4 = 3, T_SHL4 = 4, T_SHL3 = 5, T_BEAM = 6 };
/* material record, 64 doubles */
enum { K_ELASTIC, K_J2, K_JC, K_RUBBER, K_FOAM };
enum { P_KIND, P_E, P_NU, P_RHO, P_K, P_G, P_C, P_SY, P_HP, P_KIN, P_NCUR, P_CUR, P_CSC, P_CSP, P_A, P_B, P_N, P_JC, P_M, P_EPS0, P_TROOM, P_TMELT, P_RCP, P_EPSF, P_D1, P_D2, P_D3, P_D4, P_D5, P_JCF,
  P_C10, P_C01, P_C20, P_C11, P_C02, P_C30, P_KAP, P_OGM, P_OGA, P_NFOAM, P_FOAM, P_CUT, P_HGF, P_LINEAR, P_S1F, P_RATE };
/* solid history per element pair, in vectors: 0-5 stress, 6 plastic strain, 7 temperature, 8 damage, 9 rate, 10-15 back stress or 10-18 deformation gradient */
enum { H_EP = 6, H_T = 7, H_D = 8, H_R = 9, H_X = 10 };

static f8 g_ie, g_hg, g_w2;   /* energy added in this pass, largest squared frequency */

/* ================= material models ================= */
/* Flow stress is a hardening curve times a factor for strain rate and heat. The factor holds still during the return, so it is worked out once. */
static f8 flowFactor(const f8 *m, f8 rate, f8 T) {
  if (m[P_KIND] == K_JC) {
    f8 r = rate / m[P_EPS0], fr = r > 1 ? 1 + m[P_JC] * mlog(r) : 1, th = (T - m[P_TROOM]) / (m[P_TMELT] - m[P_TROOM]);
    return fr * (th <= 1e-6 ? 1 : th >= 1 ? 1e-3 : dmax(1 - mpow(th, m[P_M]), 1e-3));
  }
  return m[P_CSC] > 0 ? 1 + mpow(rate / m[P_CSC], 1 / m[P_CSP]) : 1;
}
static f8 harden(const f8 *m, f8 ep, f8 *H) {
  if (m[P_KIND] == K_JC) { f8 e = ep > 1e-7 ? ep : 1e-7, a = m[P_B] * mpow(e, m[P_N]); *H = a * m[P_N] / e; return m[P_A] + a; }
  i4 n = (i4)m[P_NCUR];
  if (n) {
    const f8 *c = PTR(f8, (u4)m[P_CUR]);
    if (ep >= c[2 * n - 2]) { *H = 0; return c[2 * n - 1]; }
    i4 a = 0; while (a < n - 2 && ep >= c[2 * a + 2]) a++;
    *H = (c[2 * a + 3] - c[2 * a + 1]) / (c[2 * a + 2] - c[2 * a]);
    return c[2 * a + 1] + *H * (ep - c[2 * a]);
  }
  *H = m[P_HP];
  return m[P_SY] + m[P_HP] * ep;
}
static f8 flow(const f8 *m, f8 ep, f8 rate, f8 T, f8 *H) { f8 f = flowFactor(m, rate, T), y = f * harden(m, ep, H); *H *= f; return y; }
/* damage added by a plastic increment: 1 means the material has failed */
INL f8 damageRate(const f8 *m, f8 triax, f8 rate, f8 T) {
  f8 r = 0;
  if (m[P_EPSF] > 0) r = 1 / m[P_EPSF];
  if (m[P_JCF] > 0) {
    f8 q = rate / m[P_EPS0], th = (T - m[P_TROOM]) / (m[P_TMELT] - m[P_TROOM]);
    if (triax > 1.5) triax = 1.5;
    f8 ef = (m[P_D1] + m[P_D2] * mexp(m[P_D3] * triax)) * (1 + (q > 1 ? m[P_D4] * mlog(q) : 0)) * (1 + (th > 0 ? m[P_D5] * th : 0));
    f8 r2 = 1 / dmax(ef, 1e-3);
    if (r2 > r) r = r2;
  }
  return r;
}
/* turn a symmetric tensor by the incremental rotation of spin w (axial vector, per step) */
INL void rotSym(V *s, V a, V b, V c) {
  V f = 1.0 / (1.0 + 0.25 * (a * a + b * b + c * c)), h = 0.5 * f;
  V Q0 = 1.0 - h * (b * b + c * c), Q1 = h * a * b - f * c, Q2 = h * a * c + f * b;
  V Q3 = h * a * b + f * c, Q4 = 1.0 - h * (a * a + c * c), Q5 = h * b * c - f * a;
  V Q6 = h * a * c - f * b, Q7 = h * b * c + f * a, Q8 = 1.0 - h * (a * a + b * b);
  V x = s[0], y = s[1], z = s[2], xy = s[3], yz = s[4], xz = s[5];
  V A0 = Q0 * x + Q1 * xy + Q2 * xz, A1 = Q0 * xy + Q1 * y + Q2 * yz, A2 = Q0 * xz + Q1 * yz + Q2 * z;
  V B0 = Q3 * x + Q4 * xy + Q5 * xz, B1 = Q3 * xy + Q4 * y + Q5 * yz, B2 = Q3 * xz + Q4 * yz + Q5 * z;
  V C0 = Q6 * x + Q7 * xy + Q8 * xz, C1 = Q6 * xy + Q7 * y + Q8 * yz, C2 = Q6 * xz + Q7 * yz + Q8 * z;
  s[0] = A0 * Q0 + A1 * Q1 + A2 * Q2;
  s[1] = B0 * Q3 + B1 * Q4 + B2 * Q5;
  s[2] = C0 * Q6 + C1 * Q7 + C2 * Q8;
  s[3] = A0 * Q3 + A1 * Q4 + A2 * Q5;
  s[4] = B0 * Q6 + B1 * Q7 + B2 * Q8;
  s[5] = A0 * Q6 + A1 * Q7 + A2 * Q8;
}
/* eigenvalues and vectors of a 3x3 symmetric matrix by Jacobi rotations; a = xx yy zz xy yz xz, columns of v */
static void eig3(const f8 *a, f8 *d, f8 v[3][3]) {
  f8 A[3][3] = {{a[0], a[3], a[5]}, {a[3], a[1], a[4]}, {a[5], a[4], a[2]}};
  for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) v[i][j] = i == j;
  for (i4 it = 0; it < 12; it++) {
    f8 off = dabs_(A[0][1]) + dabs_(A[1][2]) + dabs_(A[0][2]);
    if (off <= 1e-14 * (dabs_(A[0][0]) + dabs_(A[1][1]) + dabs_(A[2][2])) + 1e-300) break;
    for (i4 p = 0; p < 2; p++) for (i4 q = p + 1; q < 3; q++) {
      if (A[p][q] == 0) continue;
      f8 th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = (th < 0 ? -1 : 1) / (dabs_(th) + dsqrt(th * th + 1)), c = 1 / dsqrt(t * t + 1), s = t * c;
      for (i4 k = 0; k < 3; k++) { f8 x = A[k][p], y = A[k][q]; A[k][p] = c * x - s * y; A[k][q] = s * x + c * y; }
      for (i4 k = 0; k < 3; k++) { f8 x = A[p][k], y = A[q][k]; A[p][k] = c * x - s * y; A[q][k] = s * x + c * y; }
      for (i4 k = 0; k < 3; k++) { f8 x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
  }
  for (i4 i = 0; i < 3; i++) d[i] = A[i][i];
}
static f8 foamYield(const f8 *m, f8 g) {
  i4 n = (i4)m[P_NFOAM];
  const f8 *c = PTR(f8, (u4)m[P_FOAM]);
  if (n < 1) return 1e30;
  if (g <= c[0] || n < 2) return c[1];
  i4 a = 0;
  while (a < n - 2 && g >= c[2 * a + 2]) a++;
  return c[2 * a + 1] + (c[2 * a + 3] - c[2 * a + 1]) / (c[2 * a + 2] - c[2 * a]) * (g - c[2 * a]);
}
/* Update the Cauchy stress in h[0..5] for the velocity gradient increment L (dv_i/dx_j * dt, row major).
   J = current / starting volume. Returns the yield stress now (1e30 when elastic) and sets *r2 = (seq/sy)^2. */
INL V solidStress(const f8 *m, i4 kind, V *h, const V *L, V dt, V J, V *r2, M *dead) {
  V e0 = L[0], e1 = L[4], e2 = L[8], g3 = L[1] + L[3], g4 = L[5] + L[7], g5 = L[2] + L[6], tr = e0 + e1 + e2;
  V a = 0.5 * (L[7] - L[5]), b = 0.5 * (L[2] - L[6]), c = 0.5 * (L[3] - L[1]);
  f8 G = m[P_G], K = m[P_K];
  *r2 = vset(0);
  if (kind == K_RUBBER) {
    V *F = h + H_X, F0[9];
    for (i4 i = 0; i < 9; i++) F0[i] = F[i];
    /* F <- (I + L + L^2/2 + L^3/6) F : exponential of the step's gradient */
    V P[9], Q[9];
    for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) P[3 * i + j] = L[3 * i] * F0[j] + L[3 * i + 1] * F0[3 + j] + L[3 * i + 2] * F0[6 + j];
    for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) Q[3 * i + j] = L[3 * i] * P[j] + L[3 * i + 1] * P[3 + j] + L[3 * i + 2] * P[6 + j];
    for (i4 i = 0; i < 9; i++) F[i] = F0[i] + P[i] + 0.5 * Q[i];
    V b0 = F[0] * F[0] + F[1] * F[1] + F[2] * F[2], b1 = F[3] * F[3] + F[4] * F[4] + F[5] * F[5], b2 = F[6] * F[6] + F[7] * F[7] + F[8] * F[8];
    V b3 = F[0] * F[3] + F[1] * F[4] + F[2] * F[5], b4 = F[3] * F[6] + F[4] * F[7] + F[5] * F[8], b5 = F[0] * F[6] + F[1] * F[7] + F[2] * F[8];
    V Jf = F[0] * (F[4] * F[8] - F[5] * F[7]) - F[1] * (F[3] * F[8] - F[5] * F[6]) + F[2] * (F[3] * F[7] - F[4] * F[6]);
    Jf = vmax(Jf, vset(1e-6));
    V j23 = {mexp(-2.0 / 3 * mlog(Jf[0])), mexp(-2.0 / 3 * mlog(Jf[1]))};
    b0 *= j23; b1 *= j23; b2 *= j23; b3 *= j23; b4 *= j23; b5 *= j23;
    V p = m[P_KAP] * (J - 1.0);
    if (m[P_OGM] != 0) {
      for (i4 l = 0; l < VL; l++) {
        f8 bb[6] = {b0[l], b1[l], b2[l], b3[l], b4[l], b5[l]}, d[3], v[3][3], s[3], mean = 0;
        eig3(bb, d, v);
        for (i4 i = 0; i < 3; i++) { s[i] = m[P_OGM] * mpow(d[i], 0.5 * m[P_OGA]); mean += s[i] / 3; }
        for (i4 i = 0; i < 3; i++) s[i] = (s[i] - mean) / Jf[l] + p[l];
        static const i4 u[6] = {0, 1, 2, 0, 1, 0}, w[6] = {0, 1, 2, 1, 2, 2};
        for (i4 k = 0; k < 6; k++) h[k][l] = s[0] * v[u[k]][0] * v[w[k]][0] + s[1] * v[u[k]][1] * v[w[k]][1] + s[2] * v[u[k]][2] * v[w[k]][2];
      }
      return vset(1e30);
    }
    V I1 = b0 + b1 + b2;
    V q0 = b0 * b0 + b3 * b3 + b5 * b5, q1 = b3 * b3 + b1 * b1 + b4 * b4, q2 = b5 * b5 + b4 * b4 + b2 * b2, I2 = 0.5 * (I1 * I1 - (q0 + q1 + q2));
    V q3 = b0 * b3 + b3 * b1 + b5 * b4, q4 = b3 * b5 + b1 * b4 + b4 * b2, q5 = b0 * b5 + b3 * b4 + b5 * b2;
    V d1 = I1 - 3.0, d2 = I2 - 3.0;
    V W1 = m[P_C10] + 2 * m[P_C20] * d1 + m[P_C11] * d2 + 3 * m[P_C30] * d1 * d1, W2 = m[P_C01] + m[P_C11] * d1 + 2 * m[P_C02] * d2;
    V k = 2.0 / Jf, A = k * (W1 + I1 * W2), B = -k * W2;
    V s0 = A * b0 + B * q0, s1 = A * b1 + B * q1, s2 = A * b2 + B * q2, mean = (s0 + s1 + s2) * (1.0 / 3);
    h[0] = s0 - mean + p; h[1] = s1 - mean + p; h[2] = s2 - mean + p;
    h[3] = A * b3 + B * q3; h[4] = A * b4 + B * q4; h[5] = A * b5 + B * q5;
    return vset(1e30);
  }
  rotSym(h, a, b, c);
  V lt = (K - 2.0 / 3 * G) * tr;
  h[0] += lt + 2 * G * e0; h[1] += lt + 2 * G * e1; h[2] += lt + 2 * G * e2;
  h[3] += G * g3; h[4] += G * g4; h[5] += G * g5;
  if (kind == K_FOAM) {
    V R = vmax(vabs(h[0]), vmax(vabs(h[1]), vabs(h[2]))) + vabs(h[3]) + vabs(h[4]) + vabs(h[5]), sy;
    for (i4 l = 0; l < VL; l++) {
      f8 g = 1 - J[l], y = foamYield(m, g), cut = m[P_CUT] > 0 ? m[P_CUT] : y;
      sy[l] = y;
      if (R[l] > dmin(y, cut)) {
        f8 q[6] = {h[0][l], h[1][l], h[2][l], h[3][l], h[4][l], h[5][l]}, d[3], v[3][3];
        eig3(q, d, v);
        i4 hit = 0;
        for (i4 i = 0; i < 3; i++) { if (d[i] < -y) { d[i] = -y; hit = 1; } if (d[i] > cut) { d[i] = cut; hit = 1; } }
        if (hit) {
          static const i4 u[6] = {0, 1, 2, 0, 1, 0}, w[6] = {0, 1, 2, 1, 2, 2};
          for (i4 k = 0; k < 6; k++) h[k][l] = d[0] * v[u[k]][0] * v[w[k]][0] + d[1] * v[u[k]][1] * v[w[k]][1] + d[2] * v[u[k]][2] * v[w[k]][2];
          (*r2)[l] = 1;
          h[H_EP][l] = dmax(h[H_EP][l], g);
        }
      }
    }
    if (m[P_EPSF] > 0) *dead |= h[H_EP] > m[P_EPSF];
    return sy;
  }
  if (kind == K_ELASTIC) {
    if (m[P_EPSF] > 0) {
      V pm = (h[0] + h[1] + h[2]) * (1.0 / 3), x = h[0] - pm, y = h[1] - pm, z = h[2] - pm;
      V q = 1.5 * (x * x + y * y + z * z) + 3.0 * (h[3] * h[3] + h[4] * h[4] + h[5] * h[5]);
      *dead |= q > sq(3 * G * m[P_EPSF]);
    }
    return vset(1e30);
  }
  /* plastic: radial return on the deviator, relative to the back stress when hardening is kinematic (straight-line hardening only) */
  i4 kin = m[P_KIN] < 1;
  V *bs = h + H_X;
  if (kin) rotSym(bs, a, b, c);
  V pm = (h[0] + h[1] + h[2]) * (1.0 / 3), s0 = h[0] - pm, s1 = h[1] - pm, s2 = h[2] - pm, s3 = h[3], s4 = h[4], s5 = h[5];
  if (kin) { s0 -= bs[0]; s1 -= bs[1]; s2 -= bs[2]; s3 -= bs[3]; s4 -= bs[4]; s5 -= bs[5]; }
  V q2 = 1.5 * (s0 * s0 + s1 * s1 + s2 * s2) + 3.0 * (s3 * s3 + s4 * s4 + s5 * s5), q = vsqrt(q2), dg, sy;
  if (m[P_LINEAR] > 0) {
    f8 H = m[P_HP];
    sy = m[P_SY] + m[P_KIN] * H * h[H_EP];
    dg = vmax((q - sy) * (1.0 / (3 * G + H)), vset(0));
    sy += m[P_KIN] * H * dg;
  } else {
    /* smoothed total strain rate drives the rate terms: steady, and free of the ringing a raw rate brings */
    if (m[P_RATE] > 0) {
      V em = tr * (1.0 / 3), u0 = e0 - em, u1 = e1 - em, u2 = e2 - em;
      V er = vsqrt(2.0 / 3 * (u0 * u0 + u1 * u1 + u2 * u2) + 1.0 / 3 * (g3 * g3 + g4 * g4 + g5 * g5)) / dt;
      h[H_R] += 0.1 * (er - h[H_R]);
    }
    for (i4 l = 0; l < VL; l++) {
      f8 H, ep = h[H_EP][l], T = h[H_T][l], d = 0, y;
      /* below the first yield, cold: elastic whatever the rate */
      if (q[l] <= m[P_SY] && T <= m[P_TROOM] + 0.01) { dg[l] = 0; sy[l] = m[P_SY]; continue; }
      f8 F = flowFactor(m, h[H_R][l], T);
      y = F * harden(m, ep, &H); H *= F;
      if (q[l] > y) for (i4 it = 0; it < 4; it++) {
        f8 g = q[l] - 3 * G * d - y;
        d += g / (3 * G + H);
        if (d < 0) d = 0;
        y = F * harden(m, ep + d, &H); H *= F;
        if (dabs_(q[l] - 3 * G * d - y) < 1e-5 * y) break;
      }
      dg[l] = d; sy[l] = y;
    }
  }
  if (any(dg > 0.0)) {
    V qs = vmax(q, vset(1e-30)), f = 1.0 - 3 * G * dg / qs;
    if (kin) {
      V kb = (1 - m[P_KIN]) * m[P_HP] * dg / qs;    /* Prager: back stress moves along the flow direction */
      bs[0] += kb * s0; bs[1] += kb * s1; bs[2] += kb * s2; bs[3] += kb * s3; bs[4] += kb * s4; bs[5] += kb * s5;
      V r2_ = f - kb;
      s0 = s0 * r2_ + bs[0]; s1 = s1 * r2_ + bs[1]; s2 = s2 * r2_ + bs[2]; s3 = s3 * r2_ + bs[3]; s4 = s4 * r2_ + bs[4]; s5 = s5 * r2_ + bs[5];
    } else { s0 *= f; s1 *= f; s2 *= f; s3 *= f; s4 *= f; s5 *= f; }
    h[0] = s0 + pm; h[1] = s1 + pm; h[2] = s2 + pm; h[3] = s3; h[4] = s4; h[5] = s5;
    h[H_EP] += dg;
    if (m[P_RCP] > 0) h[H_T] += 0.9 * sy * dg / m[P_RCP];
    if (m[P_EPSF] > 0 || m[P_JCF] > 0) {
      for (i4 l = 0; l < VL; l++) if (dg[l] > 0) h[H_D][l] += dg[l] * damageRate(m, pm[l] / dmax(sy[l], 1.0), h[H_R][l], h[H_T][l]);
      *dead |= h[H_D] >= 1.0;
    }
  }
  *r2 = vmin(q2 / vmax(sy * sy, vset(1e-30)), vset(1));
  return sy;
}

/* ================= shared element pieces ================= */
INL void cross(V *r, const V *a, const V *b) { r[0] = a[1] * b[2] - a[2] * b[1]; r[1] = a[2] * b[0] - a[0] * b[2]; r[2] = a[0] * b[1] - a[1] * b[0]; }
INL V dot(const V *a, const V *b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
/* safe upper bound of the largest eigenvalue of a symmetric 3x3 (exact for bricks along any axes that are alike) */
INL V lamMax(V x, V y, V z, V xy, V yz, V xz) {
  V a = vabs(xy), b = vabs(yz), c = vabs(xz);
  V g = vmax(x + a + c, vmax(y + a + b, z + b + c));
  V f = vsqrt(x * x + y * y + z * z + 2.0 * (xy * xy + yz * yz + xz * xz));
  return vmin(g, f);
}
/* hexahedron in modal form: x(r,s,t) = x0 + r a1 + s a2 + t a3 + st g1 + tr g2 + rs g3 + rst g4  -> A[0..6] */
INL void modal(const V *p, V *A, i4 st) {
  V e = p[2 * 3] + p[6 * 3] - p[0] - p[4 * 3], f = p[1 * 3] + p[5 * 3] - p[3 * 3] - p[7 * 3];
  V pe = p[0] + p[4 * 3] + p[2 * 3] + p[6 * 3], pf = p[1 * 3] + p[5 * 3] + p[3 * 3] + p[7 * 3];
  V m0 = p[4 * 3] - p[0], m1 = p[5 * 3] - p[1 * 3], m2 = p[6 * 3] - p[2 * 3], m3 = p[7 * 3] - p[3 * 3];
  V u = m2 - m0, v = m1 - m3, s = m0 + m2, t = m1 + m3;
  A[0] = 0.125 * (e + f); A[1 * st] = 0.125 * (e - f); A[2 * st] = 0.125 * (s + t);
  A[3 * st] = 0.125 * (u - v); A[4 * st] = 0.125 * (u + v); A[5 * st] = 0.125 * (pe - pf); A[6 * st] = 0.125 * (s - t);
}
/* derivatives of the exact volume with respect to the six modal vectors: these are the uniform gradients */
INL V hexGrad(const V A[7][3], V G[6][3]) {
  const V *a = A[0], *b = A[1], *c = A[2], *g1 = A[3], *g2 = A[4], *g3 = A[5];
  V p[3], q[3];
  const f8 T = 8.0 / 3;
  cross(p, b, c); cross(q, g3, g2); for (i4 i = 0; i < 3; i++) G[0][i] = 8.0 * p[i] + T * q[i];
  cross(p, c, a); cross(q, g1, g3); for (i4 i = 0; i < 3; i++) G[1][i] = 8.0 * p[i] + T * q[i];
  cross(p, a, b); cross(q, g2, g1); for (i4 i = 0; i < 3; i++) G[2][i] = 8.0 * p[i] + T * q[i];
  cross(p, c, g2); cross(q, g3, b); for (i4 i = 0; i < 3; i++) G[3][i] = T * (p[i] + q[i]);
  cross(p, g1, c); cross(q, a, g3); for (i4 i = 0; i < 3; i++) G[4][i] = T * (p[i] + q[i]);
  cross(p, b, g1); cross(q, g2, a); for (i4 i = 0; i < 3; i++) G[5][i] = T * (p[i] + q[i]);
  return (dot(a, G[0]) + dot(b, G[1]) + dot(c, G[2]) + dot(g1, G[3]) + dot(g2, G[4]) + dot(g3, G[5])) * (1.0 / 3);
}
/* Physical hourglass stiffness (assumed strain), kept in a frame that turns with the element.
   A = shape now, gm = hourglass vectors at mid step, dW = modal velocity * dt, L = uniform gradient * dt.
   P[4][3] is the stored generalised force. Adds to the stress-like tensor S (9) and returns modal forces R[4][3]. */
INL V hexHourglass(const f8 *m, f8 coef, const V A[7][3], const V *gm, const V dW[7][3], const V *L, V vol, V *P, V sy, V r2, V S[9], V R[4][3], V *w2) {
  V e1[3], e2[3], e3[3], n;
  V l1 = dot(A[0], A[0]), l2 = dot(A[1], A[1]), l3 = dot(A[2], A[2]);
  n = 1.0 / vsqrt(l1); for (i4 i = 0; i < 3; i++) e1[i] = A[0][i] * n;
  cross(e3, A[0], A[1]); n = 1.0 / vsqrt(vmax(dot(e3, e3), vset(1e-300))); for (i4 i = 0; i < 3; i++) e3[i] *= n;
  cross(e2, e3, e1);
  V i1 = 1.0 / vsqrt(l1), i2 = 1.0 / vsqrt(l2), i3 = 1.0 / vsqrt(l3), q[4][3];
  for (i4 a = 0; a < 4; a++) {
    const V *g = gm + 3 * a;
    V h[3];
    for (i4 i = 0; i < 3; i++) h[i] = dW[3 + a][i] - (L[3 * i] * g[0] + L[3 * i + 1] * g[1] + L[3 * i + 2] * g[2]);
    q[a][0] = dot(e1, h); q[a][1] = dot(e2, h); q[a][2] = dot(e3, h);
  }
  f8 nu = m[P_NU], E1 = coef * m[P_E] / (1 - nu * nu), G1 = coef * m[P_G], E4 = coef * m[P_E];
  V v3 = vol * (1.0 / 3), kb = E1 * v3, ks = G1 * v3, k4 = E4 * v3 * (1.0 / 3), N[12];
  V in[3] = {i1, i2, i3};
#define BEND(j, i) (kb * (q[j][i] * in[i] * in[i] + nu * q[i][j] * in[i] * in[j]))
  N[0] = ks * ((q[0][0] * i2 + q[1][1] * i1) * i2 + (q[0][0] * i3 + q[2][2] * i1) * i3);
  N[4] = ks * ((q[1][1] * i1 + q[0][0] * i2) * i1 + (q[1][1] * i3 + q[2][2] * i2) * i3);
  N[8] = ks * ((q[2][2] * i1 + q[0][0] * i3) * i1 + (q[2][2] * i2 + q[1][1] * i3) * i2);
  N[1] = BEND(0, 1); N[2] = BEND(0, 2); N[3] = BEND(1, 0); N[5] = BEND(1, 2); N[6] = BEND(2, 0); N[7] = BEND(2, 1);
  N[9] = k4 * q[3][0] * i1 * i1; N[10] = k4 * q[3][1] * i2 * i2; N[11] = k4 * q[3][2] * i3 * i3;
#undef BEND
  V e = vset(0), s2 = vset(0);
  for (i4 k = 0; k < 12; k++) { e += P[k] * q[k / 3][k % 3]; N[k] += P[k]; }
  if (any(sy < 1e29)) {
    /* the bending the element can still carry once part of its strength is used by the mean stress */
    for (i4 k = 0; k < 12; k++) { V t = N[k] * (k / 3 == 3 ? 3.0 : 1.0) / (in[k % 3] * v3); s2 += (k % 4 == 0 && k < 9 ? 3.0 : 1.0) * t * t; }
    V lim = sy * vmax(1.5 * vsqrt(vmax(1.0 - r2, vset(0))), vset(0.06)), f = vmin(lim / vmax(vsqrt(s2), vset(1e-30)), vset(1));
    for (i4 k = 0; k < 12; k++) N[k] *= f;
  }
  for (i4 k = 0; k < 12; k++) { P[k] = N[k]; e += N[k] * q[k / 3][k % 3]; }
  V iv = 1.0 / vol;
  for (i4 a = 0; a < 4; a++) {
    for (i4 i = 0; i < 3; i++) R[a][i] = e1[i] * N[3 * a] + e2[i] * N[3 * a + 1] + e3[i] * N[3 * a + 2];
    for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) S[3 * i + j] -= R[a][i] * A[3 + a][j] * iv;
  }
  return 0.5 * e;
}
/* nodal forces from the seven modal force vectors */
INL void hexScatter(const V F[7][3], const i4 *c, const M live, f8 *fi) {
  static const f8 s1[4] = {-1, 1, 1, -1}, s2[4] = {-1, -1, 1, 1}, s3[4] = {1, -1, 1, -1};
  for (i4 k = 0; k < 4; k++) for (i4 i = 0; i < 3; i++) {
    V u = s1[k] * F[0][i] + s2[k] * F[1][i] + s3[k] * F[5][i], w = F[2][i] + s2[k] * F[3][i] + s1[k] * F[4][i] + s3[k] * F[6][i];
    V a = sel(live, 0.125 * (u - w), vset(0)), b = sel(live, 0.125 * (u + w), vset(0));
    for (i4 l = 0; l < VL; l++) { fi[3 * c[8 * l + k] + i] += a[l]; fi[3 * c[8 * l + k + 4] + i] += b[l]; }
  }
}
INL void gather(const i4 *c, i4 npe, const f8 *x, V *X) {
  for (i4 a = 0; a < npe; a++) { const f8 *p = x + 3 * c[a], *q = x + 3 * c[npe + a]; for (i4 i = 0; i < 3; i++) { V t = {p[i], q[i]}; X[3 * a + i] = t; } }
}
/* bulk viscosity: pressure (>=0, compression only) and the time step it leaves */
INL V viscosity(V tr, V dt, V len, V rho, f8 C, V *w2) {
  V c = vsqrt(C / rho), r = vmin(tr / dt, vset(0)), xi = D[D_C1] - D[D_C2] * len * r / c;
  V k = vsqrt(1.0 + xi * xi) + xi;                       /* dt = 2/w (sqrt(1+xi^2)-xi) = 2/(w k) */
  *w2 = *w2 * sel(tr < 0.0, k * k, vset(1));
  return -rho * len * r * (D[D_C1] * c - D[D_C2] * len * r);
}
/* a hexahedron with no neighbours breathes faster than one inside a mesh */
static const f8 FREE[8] = {1, 1, 1, 1, 1.45, 1.6, 1.9, 1.9};

/* ================= 8-node solid, one point ================= */
static void hex1(const i4 *bi, f8 dts GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]);
  f8 *fi = PTR(f8, I[I_FI]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]), *fr = PTR(u1, bi[B_FREE]);
  u1 *fail = PTR(u1, bi[B_FAIL]);
  V *w2e = PTR(V, bi[B_W2]);
  const V *me = PTR(V, bi[B_ME]), *V0 = PTR(V, bi[B_V0]);
  V *hist = PTR(V, bi[B_HIST]), dt = vset(dts), ieS = vset(0), hgS = vset(0), wM = vset(0);
  i4 nh = bi[B_NH], n = (bi[B_NE] + 1) / 2, kind = (i4)m[P_KIND], hg0 = nh - 14;
  f8 coef = D[D_HGC] * m[P_HGF];
  for (i4 g = FIRST(n); g < LAST(n); g++) {
    if (!(al[2 * g] | al[2 * g + 1])) continue;
    const i4 *c = conn + 16 * g;
    V *h = hist + g * nh, X[24], U[24], A[7][3], W[7][3], Am[7][3], G[6][3], L[9], so[6], sg[9], R[4][3], F[7][3], r2;
    M live = {-(long long)al[2 * g], -(long long)al[2 * g + 1]}, dead = {0, 0};
    gather(c, 8, x, X); gather(c, 8, v, U);
    for (i4 i = 0; i < 3; i++) { modal(X + i, &A[0][i], 3); modal(U + i, &W[0][i], 3); }
    for (i4 a = 0; a < 7; a++) for (i4 i = 0; i < 3; i++) { W[a][i] *= dt; Am[a][i] = A[a][i] - 0.5 * W[a][i]; }
    V vm = hexGrad(Am, G), im = 1.0 / vm;
    for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) L[3 * i + j] = im * (W[0][i] * G[0][j] + W[1][i] * G[1][j] + W[2][i] * G[2][j] + W[3][i] * G[3][j] + W[4][i] * G[4][j] + W[5][i] * G[5][j]);
    V vol = hexGrad(A, G), J = vol / V0[g], tr = L[0] + L[4] + L[8];
    for (i4 k = 0; k < 6; k++) so[k] = h[k];
    V sy = solidStress(m, kind, h, L, dt, J, &r2, &dead);
    /* time step from the uniform gradient, then bulk viscosity */
    V gxx = vset(0), gyy = gxx, gzz = gxx, gxy = gxx, gyz = gxx, gxz = gxx;
    for (i4 a = 0; a < 6; a++) { gxx += G[a][0] * G[a][0]; gyy += G[a][1] * G[a][1]; gzz += G[a][2] * G[a][2]; gxy += G[a][0] * G[a][1]; gyz += G[a][1] * G[a][2]; gxz += G[a][0] * G[a][2]; }
    V lm = lamMax(gxx, gyy, gzz, gxy, gyz, gxz), Fr = {FREE[fr[2 * g]], FREE[fr[2 * g + 1]]};
    V w2 = m[P_C] * Fr * lm / (vol * me[g]), len = 2.0 * vol / vsqrt(lm), rho = m[P_RHO] / J;
    V q = viscosity(tr, dt, len, rho, m[P_C], &w2), qo = h[hg0 + 12];
    h[hg0 + 12] = q;
    w2 = sel(live, w2, vset(0));
    wM = sel(w2 == w2, vmax(wM, w2), vset(1e300)); w2e[g] = w2;
    V de = 0.5 * vm * ((so[0] + h[0]) * L[0] + (so[1] + h[1]) * L[4] + (so[2] + h[2]) * L[8] + (so[3] + h[3]) * (L[1] + L[3]) + (so[4] + h[4]) * (L[5] + L[7]) + (so[5] + h[5]) * (L[2] + L[6]) - (q + qo) * tr);
    sg[0] = h[0] - q; sg[4] = h[1] - q; sg[8] = h[2] - q; sg[1] = sg[3] = h[3]; sg[5] = sg[7] = h[4]; sg[2] = sg[6] = h[5];
    V hge = hexHourglass(m, coef, A, Am[3], W, L, vol, h + hg0, sy, r2, sg, R, &w2);
    ieS += sel(live, de, vset(0)); hgS += sel(live, hge, vset(0));
    h[hg0 + 13] += de;
    for (i4 a = 0; a < 6; a++) for (i4 i = 0; i < 3; i++) F[a][i] = sg[3 * i] * G[a][0] + sg[3 * i + 1] * G[a][1] + sg[3 * i + 2] * G[a][2];
    for (i4 i = 0; i < 3; i++) { F[3][i] += R[0][i]; F[4][i] += R[1][i]; F[5][i] += R[2][i]; F[6][i] = R[3][i]; }
    hexScatter(F, DEST(c, 16 * g), live, fi);
    dead |= !(vol > 0.02 * V0[g]);
    if (any(dead & live)) { fail[2 * g] = (dead & live)[0] ? 1 : 0; fail[2 * g + 1] = (dead & live)[1] ? 1 : 0; FAILED; }
  }
  SUM(ie) += ieS[0] + ieS[1]; SUM(hg) += hgS[0] + hgS[1]; SUM(w2) = dmax(SUM(w2), dmax(wM[0], wM[1]));
}

/* ================= 8-node solid, eight points, constant volume change (selective reduced) ================= */
static void hex8(const i4 *bi, f8 dts GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]);
  f8 *fi = PTR(f8, I[I_FI]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]), *fr = PTR(u1, bi[B_FREE]);
  u1 *fail = PTR(u1, bi[B_FAIL]);
  V *w2e = PTR(V, bi[B_W2]);
  const V *me = PTR(V, bi[B_ME]), *V0 = PTR(V, bi[B_V0]);
  V *hist = PTR(V, bi[B_HIST]), dt = vset(dts), ieS = vset(0), wM = vset(0);
  i4 nh = bi[B_NH], n = (bi[B_NE] + 1) / 2, kind = (i4)m[P_KIND], np = (nh - 2) / 8;   /* history per point */
  const f8 gp = 0.57735026918962576;
  for (i4 g = FIRST(n); g < LAST(n); g++) {
    if (!(al[2 * g] | al[2 * g + 1])) continue;
    const i4 *c = conn + 16 * g;
    V *H = hist + g * nh, X[24], U[24], A[7][3], W[7][3], Am[7][3], G[6][3], F[7][3], r2, nf = vset(0);
    M live = {-(long long)al[2 * g], -(long long)al[2 * g + 1]};
    gather(c, 8, x, X); gather(c, 8, v, U);
    for (i4 i = 0; i < 3; i++) { modal(X + i, &A[0][i], 3); modal(U + i, &W[0][i], 3); }
    for (i4 a = 0; a < 7; a++) for (i4 i = 0; i < 3; i++) { W[a][i] *= dt; Am[a][i] = A[a][i] - 0.5 * W[a][i]; F[a][i] = vset(0); }
    V vm = hexGrad(Am, G), trm = vset(0);
    for (i4 a = 0; a < 6; a++) trm += dot(W[a], G[a]);
    trm /= vm;
    V vol = hexGrad(A, G), J = vol / V0[g], sm = vset(0), de = vset(0), bad = vset(0), wsum = vset(0);
    V gxx = vset(0), gyy = gxx, gzz = gxx, gxy = gxx, gyz = gxx, gxz = gxx;
    for (i4 a = 0; a < 6; a++) { gxx += G[a][0] * G[a][0]; gyy += G[a][1] * G[a][1]; gzz += G[a][2] * G[a][2]; gxy += G[a][0] * G[a][1]; gyz += G[a][1] * G[a][2]; gxz += G[a][0] * G[a][2]; }
    V lm = lamMax(gxx, gyy, gzz, gxy, gyz, gxz), Fr = {FREE[fr[2 * g]], FREE[fr[2 * g + 1]]};
    V w2 = 1.35 * m[P_C] * Fr * lm / (vol * me[g]), len = 2.0 * vol / vsqrt(lm), rho = m[P_RHO] / J;
    V q = viscosity(trm, dt, len, rho, m[P_C], &w2), qo = H[nh - 2];
    H[nh - 2] = q;
    w2 = sel(live, w2, vset(0));
    wM = sel(w2 == w2, vmax(wM, w2), vset(1e300)); w2e[g] = w2;
    for (i4 ip = 0; ip < 8; ip++) {
      f8 r = ip & 1 ? gp : -gp, s = ip & 2 ? gp : -gp, t = ip & 4 ? gp : -gp;
      const f8 dn[7][3] = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {0, t, s}, {t, 0, r}, {s, r, 0}, {s * t, r * t, r * s}};
      V *h = H + ip * np, L[9], so[6], w[2], B[7][3];
      M dead = {0, 0};
      for (i4 pass = 0; pass < 2; pass++) {
        const V(*Q)[3] = pass ? A : Am;
        V ja[3], jb[3], jc[3], ca[3], cb[3], cc[3];
        for (i4 i = 0; i < 3; i++) {
          ja[i] = Q[0][i] + t * Q[4][i] + s * Q[5][i] + s * t * Q[6][i];
          jb[i] = Q[1][i] + t * Q[3][i] + r * Q[5][i] + r * t * Q[6][i];
          jc[i] = Q[2][i] + s * Q[3][i] + r * Q[4][i] + r * s * Q[6][i];
        }
        cross(ca, jb, jc); cross(cb, jc, ja); cross(cc, ja, jb);
        V det = dot(ja, ca), id = 1.0 / det;
        w[pass] = det;
        for (i4 a = 0; a < 7; a++) for (i4 i = 0; i < 3; i++) B[a][i] = (dn[a][0] * ca[i] + dn[a][1] * cb[i] + dn[a][2] * cc[i]) * id;
        if (!pass) {
          for (i4 i = 0; i < 9; i++) L[i] = vset(0);
          for (i4 a = 0; a < 7; a++) for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) L[3 * i + j] += W[a][i] * B[a][j];
          V f = (trm - (L[0] + L[4] + L[8])) * (1.0 / 3);
          L[0] += f; L[4] += f; L[8] += f;
        }
      }
      for (i4 k = 0; k < 6; k++) so[k] = h[k];
      solidStress(m, kind, h, L, dt, J, &r2, &dead);
      nf += sel(dead, vset(1), vset(0));
      bad += sel(w[1] > 0.0, vset(0), vset(1));
      V p = (h[0] + h[1] + h[2]) * (1.0 / 3), s0 = h[0] - p, s1 = h[1] - p, s2 = h[2] - p;
      wsum += w[1]; sm += w[1] * p;
      de += 0.5 * w[0] * ((so[0] + h[0]) * L[0] + (so[1] + h[1]) * L[4] + (so[2] + h[2]) * L[8] + (so[3] + h[3]) * (L[1] + L[3]) + (so[4] + h[4]) * (L[5] + L[7]) + (so[5] + h[5]) * (L[2] + L[6]));
      for (i4 a = 0; a < 7; a++) {
        F[a][0] += w[1] * (s0 * B[a][0] + h[3] * B[a][1] + h[5] * B[a][2]);
        F[a][1] += w[1] * (h[3] * B[a][0] + s1 * B[a][1] + h[4] * B[a][2]);
        F[a][2] += w[1] * (h[5] * B[a][0] + h[4] * B[a][1] + s2 * B[a][2]);
      }
    }
    sm = sm / wsum - q;
    de -= 0.5 * vm * (q + qo) * trm;
    for (i4 a = 0; a < 6; a++) for (i4 i = 0; i < 3; i++) F[a][i] += sm * G[a][i];
    hexScatter(F, DEST(c, 16 * g), live, fi);
    ieS += sel(live, de, vset(0));
    H[nh - 1] += de;
    M dead = nf >= 4.0;
    dead |= !(vol > 0.02 * V0[g]) | (bad >= 4.0);
    if (any(dead & live)) { fail[2 * g] = (dead & live)[0] ? 1 : 0; fail[2 * g + 1] = (dead & live)[1] ? 1 : 0; FAILED; }
  }
  SUM(ie) += ieS[0] + ieS[1]; SUM(w2) = dmax(SUM(w2), dmax(wM[0], wM[1]));
}

/* ================= 4-node tetrahedron, pressure shared through the nodes ================= */
INL V tetGrad(const V *X, V N[4][3]) {   /* gradients times volume; returns the volume */
  V a[3], b[3], c[3];
  for (i4 i = 0; i < 3; i++) { a[i] = X[3 + i] - X[i]; b[i] = X[6 + i] - X[i]; c[i] = X[9 + i] - X[i]; }
  cross(N[1], b, c); cross(N[2], c, a); cross(N[3], a, b);
  V v = dot(a, N[1]) * (1.0 / 6);
  for (i4 i = 0; i < 3; i++) { N[1][i] *= 1.0 / 6; N[2][i] *= 1.0 / 6; N[3][i] *= 1.0 / 6; N[0][i] = -(N[1][i] + N[2][i] + N[3][i]); }
  return v;
}
/* first pass: volume each node owns now and at the start */
static void tetVolumes(const i4 *bi GROUPS) {
  const f8 *x = PTR(f8, I[I_X]), *V0 = PTR(f8, bi[B_V0]);
  f8 *na = PTR(f8, I[I_NVA]), *nb = PTR(f8, I[I_NVB]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]);
  for (i4 e = 2 * FIRST(1); e < LAST(bi[B_NE]); e++) {
    if (!al[e]) continue;
    const i4 *c = conn + 4 * e;
    const f8 *p = x + 3 * c[0], *q = x + 3 * c[1], *r = x + 3 * c[2], *s = x + 3 * c[3];
    f8 a0 = q[0] - p[0], a1 = q[1] - p[1], a2 = q[2] - p[2], b0 = r[0] - p[0], b1 = r[1] - p[1], b2 = r[2] - p[2], c0 = s[0] - p[0], c1 = s[1] - p[1], c2 = s[2] - p[2];
    f8 v = (a0 * (b1 * c2 - b2 * c1) + a1 * (b2 * c0 - b0 * c2) + a2 * (b0 * c1 - b1 * c0)) / 6;
    for (i4 k = 0; k < 4; k++) { na[DEST(c, 4 * e)[k]] += v; nb[DEST(c, 4 * e)[k]] += V0[e]; }
  }
}
static void tet4(const i4 *bi, f8 dts GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *pr = PTR(f8, I[I_NPR]);
  f8 *fi = PTR(f8, I[I_FI]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]);
  u1 *fail = PTR(u1, bi[B_FAIL]);
  V *w2e = PTR(V, bi[B_W2]);
  const V *me = PTR(V, bi[B_ME]), *V0 = PTR(V, bi[B_V0]);
  V *hist = PTR(V, bi[B_HIST]), dt = vset(dts), ieS = vset(0), wM = vset(0);
  i4 nh = bi[B_NH], n = (bi[B_NE] + 1) / 2, kind = (i4)m[P_KIND], share = kind != K_FOAM;
  f8 alpha = D[D_TETA], K = kind == K_RUBBER ? m[P_KAP] : m[P_K];
  for (i4 g = FIRST(n); g < LAST(n); g++) {
    if (!(al[2 * g] | al[2 * g + 1])) continue;
    const i4 *c = conn + 8 * g;
    V *h = hist + g * nh, X[12], U[12], Xm[12], N[4][3], L[9], so[6], r2;
    M live = {-(long long)al[2 * g], -(long long)al[2 * g + 1]}, dead = {0, 0};
    gather(c, 4, x, X); gather(c, 4, v, U);
    for (i4 i = 0; i < 12; i++) { U[i] *= dt; Xm[i] = X[i] - 0.5 * U[i]; }
    V vm = tetGrad(Xm, N), im = 1.0 / vm;
    for (i4 i = 0; i < 3; i++) for (i4 j = 0; j < 3; j++) L[3 * i + j] = im * (U[i] * N[0][j] + U[3 + i] * N[1][j] + U[6 + i] * N[2][j] + U[9 + i] * N[3][j]);
    V vol = tetGrad(X, N), J = vol / V0[g], tr = L[0] + L[4] + L[8];
    for (i4 k = 0; k < 6; k++) so[k] = h[k];
    solidStress(m, kind, h, L, dt, J, &r2, &dead);
    if (share) {
      V pa = {0.25 * (pr[c[0]] + pr[c[1]] + pr[c[2]] + pr[c[3]]), 0.25 * (pr[c[4]] + pr[c[5]] + pr[c[6]] + pr[c[7]])}, own;
      if (kind == K_RUBBER) own = K * (J - 1.0);
      else { V jl = {mlog(J[0]), mlog(J[1])}; own = K * jl; }
      V p = (1 - alpha) * pa + alpha * own, d = p - (h[0] + h[1] + h[2]) * (1.0 / 3);
      h[0] += d; h[1] += d; h[2] += d;
    }
    V gxx = vset(0), gyy = gxx, gzz = gxx, gxy = gxx, gyz = gxx, gxz = gxx;
    for (i4 a = 0; a < 4; a++) { gxx += N[a][0] * N[a][0]; gyy += N[a][1] * N[a][1]; gzz += N[a][2] * N[a][2]; gxy += N[a][0] * N[a][1]; gyz += N[a][1] * N[a][2]; gxz += N[a][0] * N[a][2]; }
    V lm = lamMax(gxx, gyy, gzz, gxy, gyz, gxz), w2 = 4.0 * m[P_C] * lm / (vol * me[g]), len = 2.0 * vol / vsqrt(4.0 * lm), rho = m[P_RHO] / J;
    V q = viscosity(tr, dt, len, rho, m[P_C], &w2), qo = h[nh - 2];
    h[nh - 2] = q;
    w2 = sel(live, w2, vset(0));
    wM = sel(w2 == w2, vmax(wM, w2), vset(1e300)); w2e[g] = w2;
    V de = 0.5 * vm * ((so[0] + h[0]) * L[0] + (so[1] + h[1]) * L[4] + (so[2] + h[2]) * L[8] + (so[3] + h[3]) * (L[1] + L[3]) + (so[4] + h[4]) * (L[5] + L[7]) + (so[5] + h[5]) * (L[2] + L[6]) - (q + qo) * tr);
    ieS += sel(live, de, vset(0));
    h[nh - 1] += de;
    V s0 = h[0] - q, s1 = h[1] - q, s2 = h[2] - q;
    for (i4 a = 0; a < 4; a++) {
      V f0 = sel(live, s0 * N[a][0] + h[3] * N[a][1] + h[5] * N[a][2], vset(0)), f1 = sel(live, h[3] * N[a][0] + s1 * N[a][1] + h[4] * N[a][2], vset(0)), f2 = sel(live, h[5] * N[a][0] + h[4] * N[a][1] + s2 * N[a][2], vset(0));
      for (i4 l = 0; l < VL; l++) { f8 *f = fi + 3 * DEST(c, 8 * g)[4 * l + a]; f[0] += f0[l]; f[1] += f1[l]; f[2] += f2[l]; }
    }
    dead |= !(vol > 0.02 * V0[g]);
    if (any(dead & live)) { fail[2 * g] = (dead & live)[0] ? 1 : 0; fail[2 * g + 1] = (dead & live)[1] ? 1 : 0; FAILED; }
  }
  SUM(ie) += ieS[0] + ieS[1]; SUM(w2) = dmax(SUM(w2), dmax(wM[0], wM[1]));
}

/* ================= shells ================= */
static const f8 GX[6][5] = {{0}, {0}, {-0.57735026918962576, 0.57735026918962576}, {-0.77459666924148338, 0, 0.77459666924148338}, {-0.86113631159405257, -0.33998104358485626, 0.33998104358485626, 0.86113631159405257}, {-0.90617984593866399, -0.53846931010568309, 0, 0.53846931010568309, 0.90617984593866399}};
static const f8 GW[6][5] = {{0}, {2}, {1, 1}, {0.55555555555555556, 0.88888888888888889, 0.55555555555555556}, {0.34785484513745386, 0.65214515486254614, 0.65214515486254614, 0.34785484513745386}, {0.23692688505618909, 0.47862867049936647, 0.56888888888888889, 0.47862867049936647, 0.23692688505618909}};
/* plane-stress update through the thickness. d: membrane (exx eyy gxy), k: curvature, s: shear (gyz gxz), all per step.
   Point history: sx sy sxy syz sxz ep T damage. Fills force and moment resultants per area; returns energy per area. */
INL V shellStack(const f8 *m, i4 nip, V *h, V *th, const V *d, const V *k, const V *gs, V dt, V *N, V *Mo, V *Q, V *util, V *syOut, V *nfail) {
  f8 E = m[P_E], nu = m[P_NU], C = E / (1 - nu * nu), G = m[P_G];
  V t = *th, en = vset(0), ezz = vset(0), u = vset(0), syM = vset(0), nf = vset(0);
  for (i4 i = 0; i < 3; i++) N[i] = Mo[i] = vset(0);
  Q[0] = Q[1] = vset(0);
  i4 plastic = m[P_KIND] == K_J2 || m[P_KIND] == K_JC;
  for (i4 ip = 0; ip < nip; ip++, h += 8) {
    V z = 0.5 * GX[nip][ip] * t, w = vset(0.5 * GW[nip][ip]), e0 = d[0] + z * k[0], e1 = d[1] + z * k[1], g = d[2] + z * k[2];
    V o0 = h[0], o1 = h[1], o2 = h[2], o3 = h[3], o4 = h[4];
    V a = h[0] + C * (e0 + nu * e1), b = h[1] + C * (e1 + nu * e0), s = h[2] + G * g, p = h[3] + G * gs[0], r = h[4] + G * gs[1];
    V dp = vset(0), ez = -nu / (1 - nu) * (e0 + e1);
    M broken = h[7] >= 1.0;
    if (plastic) {
      V ap = a + b, am = a - b, q2 = 0.25 * ap * ap + 0.75 * am * am + 3.0 * (s * s + p * p + r * r), sy;
      if (m[P_LINEAR] > 0) sy = m[P_SY] + m[P_HP] * h[5];
      f8 rate[2] = {0, 0};
      for (i4 l = 0; l < VL; l++) {
        f8 H, y, F = 1;
        if (m[P_LINEAR] > 0) { y = sy[l]; H = m[P_HP]; }
        else {
          if (m[P_RATE] > 0) rate[l] = dsqrt(4.0 / 3 * (sq(e0[l]) + sq(e1[l]) + e0[l] * e1[l] + 0.25 * sq(g[l]))) / dt[l];
          F = flowFactor(m, rate[l], h[6][l]); y = F * harden(m, h[5][l], &H); H *= F; sy[l] = y;
        }
        u[l] += w[l] * dmin(1, q2[l] / dmax(y * y, 1e-30));
        syM[l] += w[l] * y;
        if (!(q2[l] > y * y) || broken[l]) continue;
        /* consistent plane-stress return: one unknown, x = dep / seq */
        f8 A2 = 0.25 * sq(ap[l]), B2 = 0.75 * sq(am[l]) + 3 * (sq(s[l]) + sq(p[l]) + sq(r[l])), c1 = 0.5 * E / (1 - nu), c2 = 3 * G, X = 0, q = dsqrt(q2[l]), y0 = y;
        X = (q - y) / ((3 * G + H) * q);
        f8 fa = 1, fb = 1;
        for (i4 it = 0; it < 8; it++) {
          fa = 1 / (1 + c1 * X); fb = 1 / (1 + c2 * X);
          q = dsqrt(A2 * fa * fa + B2 * fb * fb);
          if (m[P_LINEAR] > 0) y = y0 + H * X * q; else { y = F * harden(m, h[5][l] + X * q, &H); H *= F; }
          f8 f = q - y;
          if (dabs_(f) < 1e-7 * y) break;
          f8 dq = -(A2 * fa * fa * fa * c1 + B2 * fb * fb * fb * c2) / q;
          X -= f / (dq - H * (q + X * dq));
          if (X < 0) X = 0;
        }
        f8 na = ap[l] * fa, nb_ = am[l] * fb;
        a[l] = 0.5 * (na + nb_); b[l] = 0.5 * (na - nb_); s[l] *= fb; p[l] *= fb; r[l] *= fb;
        dp[l] = X * q;
        f8 epz = -0.5 * X * na;                    /* plastic thinning keeps the volume */
        ez[l] = -nu / (1 - nu) * (e0[l] + e1[l] + epz) + epz;
        h[5][l] += dp[l];
        if (m[P_RCP] > 0) h[6][l] += 0.9 * y * dp[l] / m[P_RCP];
        if (m[P_EPSF] > 0 || m[P_JCF] > 0) h[7][l] += dp[l] * damageRate(m, na / 3 / dmax(q, 1), rate[l], h[6][l]);
      }
    } else if (m[P_EPSF] > 0) {
      V q2 = a * a + b * b - a * b + 3.0 * s * s;
      h[7] = sel(q2 > sq(3 * G * m[P_EPSF]), vset(1), h[7]);
    }
    V keep = sel(h[7] >= 1.0, vset(0), vset(1));
    a *= keep; b *= keep; s *= keep; p *= keep; r *= keep;
    nf += 1.0 - keep;
    h[0] = a; h[1] = b; h[2] = s; h[3] = p; h[4] = r;
    en += 0.5 * w * t * ((o0 + a) * e0 + (o1 + b) * e1 + (o2 + s) * g + 5.0 / 6 * ((o3 + p) * gs[0] + (o4 + r) * gs[1]));
    ezz += w * ez;
    V wt = w * t, zw = wt * z;
    N[0] += wt * a; N[1] += wt * b; N[2] += wt * s; Mo[0] += zw * a; Mo[1] += zw * b; Mo[2] += zw * s;
    Q[0] += 5.0 / 6 * wt * p; Q[1] += 5.0 / 6 * wt * r;
  }
  if (plastic) *th = vmax(t * (1.0 + ezz), 0.05 * t);
  *util = u; *syOut = plastic ? syM : vset(1e30); *nfail = nf;
  return en;
}
/* element axes that turn with the average of both mid lines, so in-plane shear does not spin them */
INL void quadFrame(const V *X, V e[3][3], V xl[4], V yl[4]) {
  V a[3], b[3], n[3], u[3];
  for (i4 i = 0; i < 3; i++) { a[i] = X[3 + i] + X[6 + i] - X[i] - X[9 + i]; b[i] = X[6 + i] + X[9 + i] - X[i] - X[3 + i]; }
  cross(n, a, b);
  V ln = vsqrt(dot(n, n)), il = 1.0 / ln, la = 1.0 / vsqrt(dot(a, a)), lb = 1.0 / vsqrt(dot(b, b));
  for (i4 i = 0; i < 3; i++) e[2][i] = n[i] * il;
  cross(u, b, e[2]);
  for (i4 i = 0; i < 3; i++) u[i] = u[i] * lb + a[i] * la;
  la = 1.0 / vsqrt(dot(u, u));
  for (i4 i = 0; i < 3; i++) e[0][i] = u[i] * la;
  cross(e[1], e[2], e[0]);
  V cx[3];
  for (i4 i = 0; i < 3; i++) cx[i] = 0.25 * (X[i] + X[3 + i] + X[6 + i] + X[9 + i]);
  for (i4 q = 0; q < 4; q++) { V r[3] = {X[3 * q] - cx[0], X[3 * q + 1] - cx[1], X[3 * q + 2] - cx[2]}; xl[q] = dot(r, e[0]); yl[q] = dot(r, e[1]); }
}
INL V quadB(const V *x, const V *y, V *bx, V *by) {
  V A = 0.5 * ((x[2] - x[0]) * (y[3] - y[1]) + (x[1] - x[3]) * (y[2] - y[0])), k = 0.5 / A;
  bx[0] = k * (y[1] - y[3]); bx[1] = k * (y[2] - y[0]); bx[2] = -bx[0]; bx[3] = -bx[1];
  by[0] = k * (x[3] - x[1]); by[1] = k * (x[0] - x[2]); by[2] = -by[0]; by[3] = -by[1];
  return A;
}
/* history: 0 thickness, 1 energy, 2-7 hourglass, 8.. points */
static void shell4(const i4 *bi, f8 dts GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *w = PTR(f8, I[I_W]);
  f8 *fi = PTR(f8, I[I_FI]), *mo = PTR(f8, I[I_MOM]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]);
  u1 *fail = PTR(u1, bi[B_FAIL]);
  V *w2e = PTR(V, bi[B_W2]);
  const V *me = PTR(V, bi[B_ME]);
  V *hist = PTR(V, bi[B_HIST]), dt = vset(dts), ieS = vset(0), hgS = vset(0), wM = vset(0);
  i4 nh = bi[B_NH], n = (bi[B_NE] + 1) / 2, nip = bi[B_NIP];
  f8 E = m[P_E], nu = m[P_NU], C = E / (1 - nu * nu), G = m[P_G], coef = D[D_HGC] * m[P_HGF];
  for (i4 g = FIRST(n); g < LAST(n); g++) {
    if (!(al[2 * g] | al[2 * g + 1])) continue;
    const i4 *c = conn + 8 * g;
    V *h = hist + g * nh, X[12], U[12], O[12], Xm[12], e[3][3], xl[4], yl[4], bx[4], by[4], vl[4][3], wl[4][3];
    M live = {-(long long)al[2 * g], -(long long)al[2 * g + 1]};
    gather(c, 4, x, X); gather(c, 4, v, U); gather(c, 4, w, O);
    for (i4 i = 0; i < 12; i++) { U[i] *= dt; O[i] *= dt; Xm[i] = X[i] - 0.5 * U[i]; }
    quadFrame(Xm, e, xl, yl);
    V A = quadB(xl, yl, bx, by);
    for (i4 a = 0; a < 4; a++) for (i4 i = 0; i < 3; i++) { vl[a][i] = dot(U + 3 * a, e[i]); wl[a][i] = dot(O + 3 * a, e[i]); }
#define SUM4(q, k) (q[0] * k[0] + q[1] * k[1] + q[2] * k[2] + q[3] * k[3])
#define GR(q, u, i) (q[0] * u[0][i] + q[1] * u[1][i] + q[2] * u[2][i] + q[3] * u[3][i])
    V d[3] = {GR(bx, vl, 0), GR(by, vl, 1), GR(by, vl, 0) + GR(bx, vl, 1)};
    V k[3] = {GR(bx, wl, 1), -GR(by, wl, 0), GR(by, wl, 1) - GR(bx, wl, 0)};
    V oy = 0.25 * (wl[0][1] + wl[1][1] + wl[2][1] + wl[3][1]), ox = 0.25 * (wl[0][0] + wl[1][0] + wl[2][0] + wl[3][0]);
    V gs[2] = {GR(by, vl, 2) - ox, GR(bx, vl, 2) + oy}, N[3], Mo[3], Q[2], ut, sy, nf, t0 = h[0];
    /* hourglass rates: the part of the motion the uniform gradient cannot see */
    V hx = 0.25 * (xl[0] - xl[1] + xl[2] - xl[3]), hy = 0.25 * (yl[0] - yl[1] + yl[2] - yl[3]), gm[4];
    for (i4 a = 0; a < 4; a++) gm[a] = (a & 1 ? -0.25 : 0.25) - bx[a] * hx - by[a] * hy;
    V qu = GR(gm, vl, 0), qv = GR(gm, vl, 1), qw = GR(gm, vl, 2), qx = GR(gm, wl, 0), qy = GR(gm, wl, 1);
    V iA2 = 4.0 * SUM4(bx, bx), iB2 = 4.0 * SUM4(by, by), iA = vsqrt(iA2), iB = vsqrt(iB2);   /* 1/half length, squared */
    V s1 = qw * iA + GR(by, wl, 1) / iB, s2 = qw * iB - GR(bx, wl, 0) / iA;                    /* shear that varies along each pair of edges */
    V en = shellStack(m, nip, h + 8, h, d, k, gs, dt, N, Mo, Q, &ut, &sy, &nf);
    V tA = t0 * A * (1.0 / 3), Dd = C * t0 * t0 * (1.0 / 12);
    V ks = 5.0 / 6 * G * coef * tA, *P = h + 2;
    V d0 = E * coef * tA * iA2 * qu, d1 = E * coef * tA * iB2 * qv;
    V d2 = coef * tA * Dd * (iB2 + 0.5 * (1 - nu) * iA2) * qx, d3 = coef * tA * Dd * (iA2 + 0.5 * (1 - nu) * iB2) * qy;
    V eh = P[0] * qu + P[1] * qv + P[2] * qx + P[3] * qy + P[4] * s1 + P[5] * s2;
    P[0] += d0; P[1] += d1; P[2] += d2; P[3] += d3; P[4] += ks * s1; P[5] += ks * s2;
    if (any(sy < 1e29)) {
      V it = 1.0 / tA, a0 = P[0] * it / iA, a1 = P[1] * it / iB, a2 = P[2] * it / iB * 6.0 / t0, a3 = P[3] * it / iA * 6.0 / t0, a4 = P[4] * it, a5 = P[5] * it;
      V s = vsqrt(a0 * a0 + a1 * a1 + a2 * a2 + a3 * a3 + 3.0 * (a4 * a4 + a5 * a5)), lim = sy * vmax(1.5 * vsqrt(vmax(1.0 - ut, vset(0))), vset(0.05));
      V f = vmin(lim / vmax(s, vset(1e-30)), vset(1));
      for (i4 q = 0; q < 6; q++) P[q] *= f;
    }
    eh += P[0] * qu + P[1] * qv + P[2] * qx + P[3] * qy + P[4] * s1 + P[5] * s2;
    /* forces on the shape at the end of the step */
    quadFrame(X, e, xl, yl);
    V A1 = quadB(xl, yl, bx, by);
    hx = 0.25 * (xl[0] - xl[1] + xl[2] - xl[3]); hy = 0.25 * (yl[0] - yl[1] + yl[2] - yl[3]);
    V bxx = SUM4(bx, bx), byy = SUM4(by, by), bxy = SUM4(bx, by);
    iA = 2.0 * vsqrt(bxx); iB = 2.0 * vsqrt(byy);
    V pw = P[4] * iA + P[5] * iB, py = P[4] / iB, px = P[5] / iA;
    for (i4 a = 0; a < 4; a++) {
      V ga = (a & 1 ? -0.25 : 0.25) - bx[a] * hx - by[a] * hy;
      V f0 = A1 * (bx[a] * N[0] + by[a] * N[2]) + ga * P[0], f1 = A1 * (by[a] * N[1] + bx[a] * N[2]) + ga * P[1], f2 = A1 * (bx[a] * Q[1] + by[a] * Q[0]) + ga * pw;
      V m0 = -A1 * (by[a] * Mo[1] + bx[a] * Mo[2] + 0.25 * Q[0]) + ga * P[2] - bx[a] * px, m1 = A1 * (bx[a] * Mo[0] + by[a] * Mo[2] + 0.25 * Q[1]) + ga * P[3] + by[a] * py;
      for (i4 i = 0; i < 3; i++) {
        V ff = sel(live, f0 * e[0][i] + f1 * e[1][i] + f2 * e[2][i], vset(0)), mm = sel(live, m0 * e[0][i] + m1 * e[1][i], vset(0));
        for (i4 l = 0; l < VL; l++) { fi[3 * DEST(c, 8 * g)[4 * l + a] + i] += ff[l]; mo[3 * DEST(c, 8 * g)[4 * l + a] + i] += mm[l]; }
      }
    }
    V tm = 0.5 * (bxx + byy), td = vsqrt(0.25 * (bxx - byy) * (bxx - byy) + bxy * bxy);
    V w2 = sel(live, 4.0 * C * h[0] * A1 * (tm + td) / me[g], vset(0));
    wM = sel(w2 == w2, vmax(wM, w2), vset(1e300)); w2e[g] = w2;
    en *= A; eh *= 0.5;
    ieS += sel(live, en, vset(0)); hgS += sel(live, eh, vset(0));
    h[1] += en;
    M dead = (nf > 0.6 * nip) | !(A1 > 1e-4 * A);
    if (any(dead & live)) { fail[2 * g] = (dead & live)[0] ? 1 : 0; fail[2 * g + 1] = (dead & live)[1] ? 1 : 0; FAILED; }
  }
  SUM(ie) += ieS[0] + ieS[1]; SUM(hg) += hgS[0] + hgS[1]; SUM(w2) = dmax(SUM(w2), dmax(wM[0], wM[1]));
}
INL void triFrame(const V *X, V e[3][3], V *xl, V *yl) {
  V a[3], b[3], n[3];
  for (i4 i = 0; i < 3; i++) { a[i] = X[3 + i] - X[i]; b[i] = X[6 + i] - X[i]; }
  cross(n, a, b);
  V il = 1.0 / vsqrt(dot(n, n)), la = 1.0 / vsqrt(dot(a, a));
  for (i4 i = 0; i < 3; i++) { e[2][i] = n[i] * il; e[0][i] = a[i] * la; }
  cross(e[1], e[2], e[0]);
  xl[0] = yl[0] = yl[1] = vset(0); xl[1] = dot(a, e[0]); xl[2] = dot(b, e[0]); yl[2] = dot(b, e[1]);
}
static void shell3(const i4 *bi, f8 dts GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *w = PTR(f8, I[I_W]);
  f8 *fi = PTR(f8, I[I_FI]), *mo = PTR(f8, I[I_MOM]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  const u1 *al = PTR(u1, bi[B_ALIVE]);
  u1 *fail = PTR(u1, bi[B_FAIL]);
  V *w2e = PTR(V, bi[B_W2]);
  const V *me = PTR(V, bi[B_ME]);
  V *hist = PTR(V, bi[B_HIST]), dt = vset(dts), ieS = vset(0), wM = vset(0);
  i4 nh = bi[B_NH], n = (bi[B_NE] + 1) / 2, nip = bi[B_NIP];
  f8 nu = m[P_NU], C = m[P_E] / (1 - nu * nu);
  for (i4 g = FIRST(n); g < LAST(n); g++) {
    if (!(al[2 * g] | al[2 * g + 1])) continue;
    const i4 *c = conn + 6 * g;
    V *h = hist + g * nh, X[9], U[9], O[9], Xm[9], e[3][3], xl[3], yl[3], bx[3], by[3], vl[3][3], wl[3][3];
    M live = {-(long long)al[2 * g], -(long long)al[2 * g + 1]};
    gather(c, 3, x, X); gather(c, 3, v, U); gather(c, 3, w, O);
    for (i4 i = 0; i < 9; i++) { U[i] *= dt; O[i] *= dt; Xm[i] = X[i] - 0.5 * U[i]; }
#define TRIB(A) { V kk = 0.5 / A; bx[0] = kk * (yl[1] - yl[2]); bx[1] = kk * yl[2]; bx[2] = -kk * yl[1]; by[0] = kk * (xl[2] - xl[1]); by[1] = -kk * xl[2]; by[2] = kk * xl[1]; }
#define GR3(q, u, i) (q[0] * u[0][i] + q[1] * u[1][i] + q[2] * u[2][i])
    triFrame(Xm, e, xl, yl);
    V A = 0.5 * xl[1] * yl[2];
    TRIB(A)
    for (i4 a = 0; a < 3; a++) for (i4 i = 0; i < 3; i++) { vl[a][i] = dot(U + 3 * a, e[i]); wl[a][i] = dot(O + 3 * a, e[i]); }
    V d[3] = {GR3(bx, vl, 0), GR3(by, vl, 1), GR3(by, vl, 0) + GR3(bx, vl, 1)};
    V k[3] = {GR3(bx, wl, 1), -GR3(by, wl, 0), GR3(by, wl, 1) - GR3(bx, wl, 0)};
    const f8 T = 1.0 / 3;
    /* shear is scaled by t^2/(t^2+0.1h^2)-type factor: without it a thin triangle is far too stiff in bending */
    V t0 = h[0], fs = vsqrt(t0 * t0 / (t0 * t0 + D[D_FRB] * A));
    V gs[2] = {fs * (GR3(by, vl, 2) - T * (wl[0][0] + wl[1][0] + wl[2][0])), fs * (GR3(bx, vl, 2) + T * (wl[0][1] + wl[1][1] + wl[2][1]))}, N[3], Mo[3], Q[2], ut, sy, nf;
    V en = shellStack(m, nip, h + 8, h, d, k, gs, dt, N, Mo, Q, &ut, &sy, &nf);
    Q[0] *= fs; Q[1] *= fs;
    triFrame(X, e, xl, yl);
    V A1 = 0.5 * xl[1] * yl[2];
    TRIB(A1)
    for (i4 a = 0; a < 3; a++) {
      V f0 = A1 * (bx[a] * N[0] + by[a] * N[2]), f1 = A1 * (by[a] * N[1] + bx[a] * N[2]), f2 = A1 * (bx[a] * Q[1] + by[a] * Q[0]);
      V m0 = -A1 * (by[a] * Mo[1] + bx[a] * Mo[2] + T * Q[0]), m1 = A1 * (bx[a] * Mo[0] + by[a] * Mo[2] + T * Q[1]);
      for (i4 i = 0; i < 3; i++) {
        V ff = sel(live, f0 * e[0][i] + f1 * e[1][i] + f2 * e[2][i], vset(0)), mm = sel(live, m0 * e[0][i] + m1 * e[1][i], vset(0));
        for (i4 l = 0; l < VL; l++) { fi[3 * DEST(c, 6 * g)[3 * l + a] + i] += ff[l]; mo[3 * DEST(c, 6 * g)[3 * l + a] + i] += mm[l]; }
      }
    }
    V bxx = bx[0] * bx[0] + bx[1] * bx[1] + bx[2] * bx[2], byy = by[0] * by[0] + by[1] * by[1] + by[2] * by[2], bxy = bx[0] * by[0] + bx[1] * by[1] + bx[2] * by[2];
    V tm = 0.5 * (bxx + byy), td = vsqrt(0.25 * (bxx - byy) * (bxx - byy) + bxy * bxy);
    V w2 = sel(live, 3.0 * C * h[0] * A1 * (tm + td) / me[g], vset(0));
    wM = sel(w2 == w2, vmax(wM, w2), vset(1e300)); w2e[g] = w2;
    en *= A;
    ieS += sel(live, en, vset(0));
    h[1] += en;
    M dead = (nf > 0.6 * nip) | !(A1 > 1e-4 * A);
    if (any(dead & live)) { fail[2 * g] = (dead & live)[0] ? 1 : 0; fail[2 * g + 1] = (dead & live)[1] ? 1 : 0; FAILED; }
  }
  SUM(ie) += ieS[0] + ieS[1]; SUM(w2) = dmax(SUM(w2), dmax(wM[0], wM[1]));
}

/* ================= 2-node beam: one point along the length, fibres over the section ================= */
/* section: A Iy Iz J then fibres (y, z, area). history: 0-2 section y axis, 3 torque, 4 5 shear, 6 energy, 8.. fibre stress and plastic strain */
static void beam2(const i4 *bi, f8 dt GROUPS) {
  const f8 *m = PTR(f8, I[I_MAT]) + 64 * bi[B_MAT], *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *w = PTR(f8, I[I_W]), *sec = PTR(f8, bi[B_SEC]), *fb = sec + 4;
  f8 *fi = PTR(f8, I[I_FI]), *mo = PTR(f8, I[I_MOM]), *me = PTR(f8, bi[B_ME]), *w2e = PTR(f8, bi[B_W2]);
  const i4 *conn = PTR(i4, bi[B_CONN]);
  u1 *al = PTR(u1, bi[B_ALIVE]), *fail = PTR(u1, bi[B_FAIL]);
  i4 nh = bi[B_NH], nf = bi[B_NFIB], plastic = m[P_KIND] == K_J2 || m[P_KIND] == K_JC;
  f8 E = m[P_E], GA = 5.0 / 6 * m[P_G] * sec[0], GJ = m[P_G] * sec[3];
  for (i4 e = FIRST(1); e < LAST(bi[B_NE]); e++) {
    if (!al[e]) continue;
    f8 *h = PTR(f8, bi[B_HIST]) + e * nh;
    const i4 a = 3 * conn[2 * e], b = 3 * conn[2 * e + 1];
    f8 ex[3], ey[3], ez[3], du[3], r[3], dw[3], wm[3], L = 0;
    for (i4 i = 0; i < 3; i++) { du[i] = (v[b + i] - v[a + i]) * dt; r[i] = x[b + i] - x[a + i] - 0.5 * du[i]; dw[i] = (w[b + i] - w[a + i]) * dt; wm[i] = 0.5 * (w[b + i] + w[a + i]) * dt; L += r[i] * r[i]; }
    L = dsqrt(L);
    /* carry the section axis with the mean spin of both ends, half a step at a time */
    f8 k0[3] = {h[0] + 0.5 * (wm[1] * h[2] - wm[2] * h[1]), h[1] + 0.5 * (wm[2] * h[0] - wm[0] * h[2]), h[2] + 0.5 * (wm[0] * h[1] - wm[1] * h[0])};
    for (i4 half = 0;; half++) {
      f8 q = 0, l = 0;
      if (half) { L = 0; for (i4 i = 0; i < 3; i++) { r[i] += 0.5 * du[i]; L += r[i] * r[i]; k0[i] = h[i]; } L = dsqrt(L); }
      for (i4 i = 0; i < 3; i++) { ex[i] = r[i] / L; q += ex[i] * k0[i]; }
      for (i4 i = 0; i < 3; i++) { ey[i] = k0[i] - q * ex[i]; l += ey[i] * ey[i]; }
      l = 1 / dsqrt(l);
      for (i4 i = 0; i < 3; i++) ey[i] *= l;
      ez[0] = ex[1] * ey[2] - ex[2] * ey[1]; ez[1] = ex[2] * ey[0] - ex[0] * ey[2]; ez[2] = ex[0] * ey[1] - ex[1] * ey[0];
      if (half) break;
#define DOT(p, q) (p[0] * q[0] + p[1] * q[1] + p[2] * q[2])
      f8 e0 = DOT(ex, du) / L, kx = DOT(ex, dw) / L, ky = DOT(ey, dw) / L, kz = DOT(ez, dw) / L, gy = DOT(ey, du) / L - DOT(ez, wm), gz = DOT(ez, du) / L + DOT(ey, wm);
      f8 sy = 1 / (1 / GA + L * L / (12 * E * sec[2])), sz = 1 / (1 / GA + L * L / (12 * E * sec[1]));   /* makes one element exact in elastic bending */
      f8 en = 0.5 * L * (h[3] * kx + h[4] * gy + h[5] * gz), N = 0, My = 0, Mz = 0, broken = 0;
      for (i4 i = 0; i < nf; i++) {
        const f8 *f = fb + 3 * i;
        f8 *s = h + 8 + 2 * i, d = e0 + f[1] * ky - f[0] * kz, o = s[0], t = o + E * d;
        if (plastic) {
          f8 H, Y = flow(m, s[1], dabs_(d) / dt, 0, &H);
          if (dabs_(t) > Y) { f8 dp = (dabs_(t) - Y) / (E + H); s[1] += dp; t -= (t > 0 ? 1 : -1) * E * dp; }
          if (m[P_EPSF] > 0 && s[1] > m[P_EPSF]) { t = 0; broken += 1; }
        }
        s[0] = t;
        en += 0.5 * L * f[2] * (o + t) * d;
        N += f[2] * t; My += f[2] * f[1] * t; Mz -= f[2] * f[0] * t;
      }
      h[3] += GJ * kx; h[4] += sy * gy; h[5] += sz * gz;
      en += 0.5 * L * (h[3] * kx + h[4] * gy + h[5] * gz);
      h[6] += en; SUM(ie) += en;
      if (nf && broken > 0.6 * nf) { fail[e] = 1; FAILED; }
      dw[0] = N; dw[1] = My; dw[2] = Mz;
      f8 l2 = h[0], l3 = h[1], l4 = h[2];
      h[0] = l2 + wm[1] * k0[2] - wm[2] * k0[1]; h[1] = l3 + wm[2] * k0[0] - wm[0] * k0[2]; h[2] = l4 + wm[0] * k0[1] - wm[1] * k0[0];
    }
    for (i4 i = 0; i < 3; i++) h[i] = ey[i];
    f8 N = dw[0], My = dw[1], Mz = dw[2];
    for (i4 i = 0; i < 3; i++) {
      f8 f = N * ex[i] + h[4] * ey[i] + h[5] * ez[i], q = h[3] * ex[i] + My * ey[i] + Mz * ez[i], s = 0.5 * L * (h[5] * ey[i] - h[4] * ez[i]);
      const i4 p1 = BEAM_END(a, 2 * e), p2 = BEAM_END(b, 2 * e + 1);
      fi[p1 + i] -= f; fi[p2 + i] += f; mo[p1 + i] += s - q; mo[p2 + i] += s + q;
    }
    w2e[e] = 4 * E * sec[0] / (L * me[e]);
    if (!(w2e[e] < 1e300)) SUM(w2) = 1e300;
    SUM(w2) = dmax(SUM(w2), w2e[e]);
  }
}

/* ================= tables ================= */
static f8 table(i4 k, f8 t) {
  if (k < 0) return 1;
  const f8 *p = PTR(f8, PTR(i4, I[I_TABP])[k]);
  i4 n = PTR(i4, I[I_TABN])[k], a = 0, b = n - 1;
  if (n < 1) return 0;
  if (t <= p[0]) return p[1];
  if (t >= p[2 * b]) return p[2 * b + 1];
  while (b - a > 1) { i4 c = (a + b) >> 1; if (p[2 * c] <= t) a = c; else b = c; }
  return p[2 * a + 1] + (p[2 * b + 1] - p[2 * a + 1]) * (t - p[2 * a]) / (p[2 * b] - p[2 * a]);
}

/* ================= contact ================= */
/* Faces: 4 node numbers (a triangle repeats the last), ordered outward from element A. State 0 inside the body, 1 outward of A, 2 outward of B, 3 shell (both sides). */
static i4 nSeg, *segL, nCn, *cnL, *cnHead, *pSeg, *oSeg, *oHead, *hashHead, *hashNode, hashMask, *tmpI, nPairs, maxPairs, *cnIdx, *oldIdx;
static signed char *pSide, *oSide;
static f8 *nodeN, *kNow, *kPrev, margin, moved, segMean;
static u1 *inContact;
static f8 *pen0, *penEff;
static void needRebuild(void) { moved = 1e30; }
static void contactInit(void) {
  i4 nn = I[I_NN], nf = I[I_NF];
  maxPairs = I[I_MAXPAIR];
  segL = alloc(4 * nf); cnL = alloc(4 * nn); cnHead = alloc(4 * (nn + 2)); oHead = alloc(4 * (nn + 2)); cnIdx = alloc(4 * nn); oldIdx = alloc(4 * nn);
  pSeg = alloc(4 * maxPairs); oSeg = alloc(4 * maxPairs); pSide = alloc(maxPairs); oSide = alloc(maxPairs); tmpI = alloc(12 * maxPairs);
  i4 h = 1024; while (h < 2 * nn) h *= 2;
  hashMask = h - 1; hashHead = alloc(4 * (h + 1)); hashNode = alloc(4 * nn);
  nodeN = alloc(24 * nn); kNow = alloc(8 * nn); kPrev = alloc(8 * nn); pen0 = alloc(8 * nn); penEff = alloc(8 * nn); inContact = alloc(nn);
  for (i4 i = 0; i < nn; i++) { kNow[i] = kPrev[i] = pen0[i] = penEff[i] = 0; inContact[i] = 0; cnIdx[i] = oldIdx[i] = -1; }
  nCn = 0; nPairs = 0; cnHead[0] = 0;
  needRebuild();
}
INL void segNodes(i4 f, i4 *q) {
  const i4 *n = PTR(i4, I[I_FN]) + 4 * f;
  if (PTR(u1, I[I_FST])[f] == 2) { if (n[3] == n[2]) { q[0] = n[0]; q[1] = n[2]; q[2] = n[1]; q[3] = n[1]; } else { q[0] = n[3]; q[1] = n[2]; q[2] = n[1]; q[3] = n[0]; } }
  else { q[0] = n[0]; q[1] = n[1]; q[2] = n[2]; q[3] = n[3]; }
}
/* closest point on a face: weights W, unit normal n, signed distance d; r = how far outside the face (<=1 inside) */
static f8 project(const f8 *x, const f8 *p, const i4 *q, f8 *W, f8 *n, f8 *d) {
  const f8 *a = x + 3 * q[0], *b = x + 3 * q[1], *c = x + 3 * q[2], *e = x + 3 * q[3];
  f8 l;
  if (q[3] == q[2]) {
    f8 u[3], v[3], r[3];
    for (i4 i = 0; i < 3; i++) { u[i] = b[i] - a[i]; v[i] = c[i] - a[i]; r[i] = p[i] - a[i]; }
    n[0] = u[1] * v[2] - u[2] * v[1]; n[1] = u[2] * v[0] - u[0] * v[2]; n[2] = u[0] * v[1] - u[1] * v[0];
    f8 uu = DOT(u, u), vv = DOT(v, v), uv = DOT(u, v), ru = DOT(r, u), rv = DOT(r, v), det = uu * vv - uv * uv;
    if (det <= 0) return 1e9;
    f8 s = (vv * ru - uv * rv) / det, t = (uu * rv - uv * ru) / det;
    l = 1 / dsqrt(DOT(n, n)); n[0] *= l; n[1] *= l; n[2] *= l;
    *d = DOT(r, n);
    W[0] = 1 - s - t; W[1] = s; W[2] = t; W[3] = 0;
    return 1 - 2 * dmin(W[0], dmin(s, t));
  }
  f8 c0[3], c1[3], c2[3], c3[3], r = 0, s = 0, t1[3], t2[3], g[3]; i4 away = 0;
  for (i4 i = 0; i < 3; i++) { c0[i] = 0.25 * (a[i] + b[i] + c[i] + e[i]) - p[i]; c1[i] = 0.25 * (b[i] + c[i] - a[i] - e[i]); c2[i] = 0.25 * (c[i] + e[i] - a[i] - b[i]); c3[i] = 0.25 * (a[i] + c[i] - b[i] - e[i]); }
  for (i4 it = 0; it < 4; it++) {
    for (i4 i = 0; i < 3; i++) { t1[i] = c1[i] + s * c3[i]; t2[i] = c2[i] + r * c3[i]; g[i] = -(c0[i] + r * c1[i] + s * c2[i] + r * s * c3[i]); }
    f8 A = DOT(t1, t1), B = DOT(t2, t2), C = DOT(t1, t2), R = DOT(g, t1), S = DOT(g, t2), det = A * B - C * C;
    if (det <= 0) return 1e9;
    f8 dr = (B * R - C * S) / det, ds = (A * S - C * R) / det;
    r += dr; s += ds;
    if (r > 1.5) r = 1.5; if (r < -1.5) r = -1.5; if (s > 1.5) s = 1.5; if (s < -1.5) s = -1.5;
    if (dabs_(dr) + dabs_(ds) < 1e-6) break;
    if (it == 0 && (dabs_(r) >= 1.5 || dabs_(s) >= 1.5)) FAR_OUT;
  }
  for (i4 i = 0; i < 3; i++) { t1[i] = c1[i] + s * c3[i]; t2[i] = c2[i] + r * c3[i]; g[i] = -(c0[i] + r * c1[i] + s * c2[i] + r * s * c3[i]); }
  n[0] = t1[1] * t2[2] - t1[2] * t2[1]; n[1] = t1[2] * t2[0] - t1[0] * t2[2]; n[2] = t1[0] * t2[1] - t1[1] * t2[0];
  l = 1 / dsqrt(DOT(n, n)); n[0] *= l; n[1] *= l; n[2] *= l;
  *d = DOT(g, n);
  W[0] = 0.25 * (1 - r) * (1 - s); W[1] = 0.25 * (1 + r) * (1 - s); W[2] = 0.25 * (1 + r) * (1 + s); W[3] = 0.25 * (1 - r) * (1 + s);
  return away ? 2 : dmax(dabs_(r), dabs_(s));
}
static u4 hashOf(i4 a, i4 b, i4 c) { return ((u4)a * 73856093u ^ (u4)b * 19349663u ^ (u4)c * 83492791u) & (u4)hashMask; }
INL i4 ifloor(f8 a) { i4 i = (i4)a; return i > a ? i - 1 : i; }
static void rebuild(f8 dt) {
  i4 nn = I[I_NN], nf = I[I_NF], np = I[I_NPART];
  const f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *ft = PTR(f8, I[I_FT]), *dep = PTR(f8, I[I_FDEP]), *nt = PTR(f8, I[I_NODET]), *mc = PTR(f8, I[I_MC]), *mu = PTR(f8, I[I_PAIRMU]);
  const u1 *st = PTR(u1, I[I_FST]), *flag = PTR(u1, I[I_NODEFLAG]);
  const i4 *fp = PTR(i4, I[I_FPART]), *npt = PTR(i4, I[I_NODEPART]), *en = PTR(i4, I[I_ELEMNODE]), *fa = PTR(i4, I[I_FA]), *fbb = PTR(i4, I[I_FB]);
  i4 first = I[I_REBUILDS] == 0;
  I[I_REBUILDS]++;
  /* keep the old list so each node remembers which side of a face it was on */
  { i4 *t = pSeg; pSeg = oSeg; oSeg = t; signed char *s = pSide; pSide = oSide; oSide = s; t = cnHead; cnHead = oHead; oHead = t; t = cnIdx; cnIdx = oldIdx; oldIdx = t; }
  for (i4 i = 0; i < nn; i++) { cnIdx[i] = -1; }
  for (i4 i = 0; i < 3 * nn; i++) nodeN[i] = 0;
  nSeg = 0; nCn = 0; segMean = 0;
  f8 lo[3] = {1e30, 1e30, 1e30}, hi[3] = {-1e30, -1e30, -1e30}, tmax = 0;
  for (i4 f = 0; f < nf; f++) {
    if (!st[f]) continue;
    i4 q[4], allow = 0;
    for (i4 p = 0; p < np; p++) if (mu[fp[f] * np + p] >= 0) allow = 1;
    if (!allow) continue;
    segNodes(f, q);
    segL[nSeg++] = f;
    f8 a[3], b[3], n[3], l2 = 0;
    for (i4 i = 0; i < 3; i++) { a[i] = x[3 * q[2] + i] - x[3 * q[0] + i]; b[i] = x[3 * q[3] + i] - x[3 * q[1] + i]; l2 += dmax(a[i] * a[i], b[i] * b[i]); }
    segMean += dsqrt(l2);
    n[0] = a[1] * b[2] - a[2] * b[1]; n[1] = a[2] * b[0] - a[0] * b[2]; n[2] = a[0] * b[1] - a[1] * b[0];
    f8 l = dsqrt(DOT(n, n)); if (l > 0) l = 1 / l;
    for (i4 k = 0; k < 4; k++) {
      i4 i = q[k];
      nodeN[3 * i] += n[0] * l; nodeN[3 * i + 1] += n[1] * l; nodeN[3 * i + 2] += n[2] * l;
      if (cnIdx[i] < 0 && mc[i] > 0 && !(flag[i] & 4)) {
        cnIdx[i] = nCn; cnL[nCn++] = i;
        for (i4 j = 0; j < 3; j++) { lo[j] = dmin(lo[j], v[3 * i + j]); hi[j] = dmax(hi[j], v[3 * i + j]); }
        tmax = dmax(tmax, nt[i]);
      }
    }
  }
  nPairs = 0;
  /* lone nodes (beams) can touch faces too */
  for (i4 i = 0; i < nn; i++) if ((flag[i] & 8) && cnIdx[i] < 0 && !(flag[i] & 4)) { cnIdx[i] = nCn; cnL[nCn++] = i; tmax = dmax(tmax, nt[i]); }
  if (!nSeg || !nCn) { for (i4 i = 0; i <= nCn; i++) cnHead[i] = 0; moved = 0; margin = 1e30; return; }
  segMean /= nSeg;
  f8 vr = dsqrt(sq(hi[0] - lo[0]) + sq(hi[1] - lo[1]) + sq(hi[2] - lo[2]));
  margin = dmin(0.35 * segMean, dmax(0.02 * segMean, 40 * vr * dt));
  f8 cell = dmax(0.7 * segMean, 2 * margin + 2 * tmax), ic = 1 / cell;
  for (i4 i = 0; i <= hashMask + 1; i++) hashHead[i] = 0;
  for (i4 k = 0; k < nCn; k++) { const f8 *p = x + 3 * cnL[k]; tmpI[k] = (i4)hashOf(ifloor(p[0] * ic), ifloor(p[1] * ic), ifloor(p[2] * ic)); hashHead[tmpI[k] + 1]++; }
  for (i4 i = 0; i <= hashMask; i++) hashHead[i + 1] += hashHead[i];
  for (i4 k = 0; k < nCn; k++) hashNode[hashHead[tmpI[k]]++] = cnL[k];
  for (i4 i = hashMask + 1; i > 0; i--) hashHead[i] = hashHead[i - 1];
  hashHead[0] = 0;
  i4 *pn = tmpI, *ps = tmpI + maxPairs, *pd = tmpI + 2 * maxPairs, lost = 0;
  FACES(k, nSeg) {
    i4 f = segL[k], q[4], shell = st[f] == 3, own = st[f] == 2 ? fbb[f] : fa[f];
    segNodes(f, q);
    f8 bl[3], bh[3], ex = margin + ft[f] + tmax;
    for (i4 j = 0; j < 3; j++) { bl[j] = 1e30; bh[j] = -1e30; for (i4 a = 0; a < 4; a++) { f8 c = x[3 * q[a] + j]; bl[j] = dmin(bl[j], c); bh[j] = dmax(bh[j], c); } bl[j] -= ex; bh[j] += ex; }
    i4 i0 = ifloor(bl[0] * ic), i1 = ifloor(bh[0] * ic), j0 = ifloor(bl[1] * ic), j1 = ifloor(bh[1] * ic), k0 = ifloor(bl[2] * ic), k1 = ifloor(bh[2] * ic);
    f8 cells = (f8)(i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1);
    i4 whole = cells > 2.0 * nCn;                       /* a huge face: test every node instead of walking empty cells */
    for (i4 ci = whole ? 0 : i0; ci <= (whole ? 0 : i1); ci++) for (i4 cj = whole ? 0 : j0; cj <= (whole ? 0 : j1); cj++) for (i4 ck = whole ? 0 : k0; ck <= (whole ? 0 : k1); ck++) {
      i4 h0 = 0, h1 = nCn;
      if (!whole) { u4 h = hashOf(ci, cj, ck); h0 = hashHead[h]; h1 = hashHead[h + 1]; }
      for (i4 z = h0; z < h1; z++) {
        i4 s = whole ? cnL[z] : hashNode[z];
        const f8 *p = x + 3 * s;
        if (p[0] < bl[0] || p[0] > bh[0] || p[1] < bl[1] || p[1] > bh[1] || p[2] < bl[2] || p[2] > bh[2]) continue;
        if (!whole && (ifloor(p[0] * ic) != ci || ifloor(p[1] * ic) != cj || ifloor(p[2] * ic) != ck)) continue;  /* another cell with the same hash */
        if (s == q[0] || s == q[1] || s == q[2] || s == q[3]) continue;
        i4 sp = npt[s];
        if (mu[fp[f] * np + sp] < 0) continue;
        if (sp == fp[f] && own >= 0 && !shell) { const i4 *e = en + 8 * own; i4 same = 0; for (i4 a = 0; a < 8; a++) if (e[a] == s) same = 1; if (same) continue; }
        f8 W[4], n[3], d, r = project(x, p, q, W, n, &d), tc = ft[f] + nt[s];
        f8 slack = 1 + 2 * margin / dmax(segMean * 0.35, 1e-30);
        if (r > dmin(slack, 2.0)) continue;
        i4 side = 0, old = oldIdx[s];
        if (old >= 0) for (i4 a = oHead[old]; a < oHead[old + 1]; a++) if (oSeg[a] == f) { side = oSide[a]; break; }
        if (shell) {
          if (dabs_(d) > margin + tc) continue;
          if (!side) side = d >= 0 ? 1 : -1;
        } else {
          if (d > margin + tc || d < -dep[f]) continue;
          if (sp == fp[f]) { const f8 *nn_ = nodeN + 3 * s; if (DOT(nn_, n) > 0.2 * dsqrt(DOT(nn_, nn_))) continue; }
          if (!side) side = d - nt[s] > -(inContact[s] || first ? 0.35 : 0.08) * dep[f] ? 1 : -1;     /* already behind the face: wait until it comes out */
        }
        PUSH_PAIR(cnIdx[s], f, side);
      }
    }
  }
  FACES_END
  if (lost) I[I_ERR] |= 4;
  for (i4 i = 0; i <= nCn; i++) cnHead[i] = 0;
  for (i4 i = 0; i < nPairs; i++) cnHead[pn[i] + 1]++;
  for (i4 i = 0; i < nCn; i++) cnHead[i + 1] += cnHead[i];
  for (i4 i = 0; i < nPairs; i++) { i4 a = cnHead[pn[i]]++; pSeg[a] = ps[i]; pSide[a] = (signed char)pd[i]; }
  for (i4 i = nCn; i > 0; i--) cnHead[i] = cnHead[i - 1];
  cnHead[0] = 0;
  I[I_NPAIR] = nPairs;
  moved = 0;
}
static void contactForces(f8 dt) {
  const f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *ft = PTR(f8, I[I_FT]), *dep = PTR(f8, I[I_FDEP]), *nt = PTR(f8, I[I_NODET]), *mc = PTR(f8, I[I_MC]), *mu = PTR(f8, I[I_PAIRMU]);
  const u1 *st = PTR(u1, I[I_FST]);
  const i4 *fp = PTR(i4, I[I_FPART]), *npt = PTR(i4, I[I_NODEPART]);
  f8 *fc = PTR(f8, I[I_FC]), *pf = PTR(f8, I[I_PF]);
  i4 np = I[I_NPART];
  /* relative motion since the last search decides when to search again */
  f8 lo[3] = {1e30, 1e30, 1e30}, hi[3] = {-1e30, -1e30, -1e30};
  for (i4 k = 0; k < nCn; k++) { const f8 *p = v + 3 * cnL[k]; for (i4 j = 0; j < 3; j++) { if (p[j] < lo[j]) lo[j] = p[j]; if (p[j] > hi[j]) hi[j] = p[j]; } }
  f8 step = nCn ? dt * dsqrt(sq(hi[0] - lo[0]) + sq(hi[1] - lo[1]) + sq(hi[2] - lo[2])) : 0;
  moved += step;
  if (moved > 0.9 * margin) rebuild(dt);
  if (!nPairs) return;
  { f8 *t = kPrev; kPrev = kNow; kNow = t; }
  for (i4 k = 0; k < nCn; k++) kNow[cnL[k]] = 0;
  f8 idt2 = 1 / (dt * dt), al = D[D_KN];
  SLAVES(k, nCn) {
    i4 a0 = cnHead[k], a1 = cnHead[k + 1], s = cnL[k], n = 0;
    if (a0 == a1) { inContact[s] = 0; continue; }
    struct { f8 pen, n[3], W[4], c[3]; i4 q[4], f; } H[16];
    const f8 *p = x + 3 * s;
    for (i4 a = a0; a < a1; a++) {
      i4 f = pSeg[a], q[4], sh = st[f] == 3;
      if (!st[f]) continue;
      segNodes(f, q);
      f8 W[4], nn[3], d, r = project(x, p, q, W, nn, &d), tc = ft[f] + nt[s];
      if (r > 1.03) { continue; }
      if (sh) d *= pSide[a];
      else if (pSide[a] < 0) { if (d >= 0) pSide[a] = 1; else continue; }
      f8 pen = tc - d;
      if (pen < -0.05 * segMean) continue;             /* a face just missed still counts as a witness that the node is outside */
      if (pen > (sh ? tc + 0.5 * segMean : tc + 0.8 * dep[f])) { if (!sh) pSide[a] = -1; continue; }
      if (n == 16) continue;
      if (sh && pSide[a] < 0) { nn[0] = -nn[0]; nn[1] = -nn[1]; nn[2] = -nn[2]; }
      H[n].pen = pen; H[n].f = f;
      for (i4 i = 0; i < 3; i++) H[n].n[i] = nn[i];
      for (i4 i = 0; i < 4; i++) { H[n].W[i] = dmax(0, dmin(1, W[i])); H[n].q[i] = q[i]; }
      for (i4 i = 0; i < 3; i++) H[n].c[i] = 0.25 * (x[3 * q[0] + i] + x[3 * q[1] + i] + x[3 * q[2] + i] + x[3 * q[3] + i]);
      n++;
    }
    /* Around an outside corner a node is only as deep as its shallowest face: drop the others, or it would be thrown out sideways.
       Two faces meet at an outside corner when each lies behind the other. In a notch both keep pushing. */
    for (i4 i = 0; i < n; i++) for (i4 j = 0; j < n; j++) {
      if (i == j || H[i].pen <= H[j].pen || H[i].pen <= 0 || fp[H[i].f] != fp[H[j].f] || DOT(H[i].n, H[j].n) > 0.7) continue;
      f8 r[3] = {H[j].c[0] - H[i].c[0], H[j].c[1] - H[i].c[1], H[j].c[2] - H[i].c[2]};
      if (DOT(r, H[i].n) <= 0 && DOT(r, H[j].n) >= 0) { H[i].pen = -1; }
    }
    { i4 k2 = 0; for (i4 i = 0; i < n; i++) if (H[i].pen > 0) { if (k2 != i) H[k2] = H[i]; k2++; } n = k2; }
    if (!n) { inContact[s] = 0; pen0[s] = penEff[s] = 0; continue; }
f8 effNow = 0;
    inContact[s] = 1;
    f8 deepest = 0;
    i4 done[3], nd = 0;
    while (nd < 3) {
      /* faces that share a normal are one surface: push on the deepest only */
      i4 b = -1;
      for (i4 i = 0; i < n; i++) {
        i4 ok = 1;
        for (i4 j = 0; j < nd; j++) if (done[j] == i || DOT(H[i].n, H[done[j]].n) > 0.7) ok = 0;
        if (ok && (b < 0 || H[i].pen > H[b].pen)) b = i;
      }
      if (b < 0) break;
      done[nd++] = b;
      f8 pen = H[b].pen, *nv = H[b].n, *W = H[b].W;
      deepest = dmax(deepest, pen);
      i4 *q = H[b].q, f = H[b].f;
      f8 im = 1 / mc[s], lim = 1, vr[3] = {v[3 * s], v[3 * s + 1], v[3 * s + 2]};
      for (i4 i = 0; i < 4; i++) { im += W[i] * W[i] / mc[q[i]]; for (i4 j = 0; j < 3; j++) vr[j] -= W[i] * v[3 * q[i] + j]; }
      /* depth counts only as far as the node could have moved in since the last step. Parts that overlap as modelled, and nodes
         that find themselves inside a face laid bare by a failed element, therefore start without a kick. */
      if (nd == 1) {
        f8 ok = penEff[s] + 1.5 * dt * dmax(0, -DOT(vr, nv));
        if (pen - pen0[s] > ok) pen0[s] = pen - ok;
      }
      pen -= pen0[s];
      if (pen <= 0) continue;
      if (nd == 1) effNow = pen;
      /* several nodes pressing on one: share, or the sum outruns the time step */
      f8 cap = 0.35 * idt2;
      if (kPrev[s] > cap * mc[s]) lim = cap * mc[s] / kPrev[s];
      for (i4 i = 0; i < 4; i++) if (kPrev[q[i]] > cap * mc[q[i]]) lim = dmin(lim, cap * mc[q[i]] / kPrev[q[i]]);
      f8 raw = al * idt2 / im, kn = raw * lim, vn = DOT(vr, nv), fn = kn * pen - D[D_CDAMP] * 2 * dsqrt(kn / im) * vn;
      ADD_STIFF(s, q, W, raw);
      if (fn <= 0) continue;
      f8 F[3], vt[3], vv = 0, m_ = mu[fp[f] * np + npt[s]];
      for (i4 j = 0; j < 3; j++) { vt[j] = vr[j] - vn * nv[j]; vv += vt[j] * vt[j]; }
      vv = dsqrt(vv);
      /* friction: just enough to stop the sliding within a few steps, never more than mu * normal force */
      f8 stick = 0.25 * lim * vv / (im * dt), ff = dmin(m_ * fn, stick);
      for (i4 j = 0; j < 3; j++) F[j] = fn * nv[j] - (vv > 0 ? ff * vt[j] / vv : 0);
      ADD_PUSH(s, q, W, F);
      i4 pa = npt[s], pb = fp[f];
      ADD_PAIR(pa, pb, F);
    }
    if (pen0[s] > deepest) pen0[s] = deepest;
    penEff[s] = effNow;
  }
  SLAVES_END
}

/* ================= rigid walls ================= */
/* 0-2 point, 3-5 normal, 6-8 velocity, 9 moving mass (0 = driven), 10 friction, 11-13 impulse, 14 table of speed along the normal, 15 half size, 16 node list, 17 count */
static void walls(f8 dt) {
  const f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *mc = PTR(f8, I[I_MC]);
  f8 *fc = PTR(f8, I[I_FC]);
  const u1 *flag = PTR(u1, I[I_NODEFLAG]);
  for (i4 k = 0; k < I[I_NWALL]; k++) {
    f8 *w = PTR(f8, I[I_WALLD]) + 24 * k, imp[3] = {0, 0, 0};
    if (w[14] >= 0) { f8 s = table((i4)w[14], D[D_T]); for (i4 j = 0; j < 3; j++) w[6 + j] = s * w[3 + j]; }
    const i4 *L = PTR(i4, (u4)w[16]);
    i4 n = (i4)w[17];
    NEAR_WALL(L, n, w);
    for (i4 q = 0; q < n; q++) {
      i4 i = L[q];
      if (flag[i] & 4 || mc[i] <= 0) continue;
      const f8 *p = x + 3 * i;
      f8 r[3] = {p[0] - w[0], p[1] - w[1], p[2] - w[2]}, d = r[0] * w[3] + r[1] * w[4] + r[2] * w[5];
      if (d >= 0) continue;
      if (w[15] > 0 && (DOT(r, r) - d * d > sq(w[15]) || d < -w[15])) continue;
      f8 m = mc[i], kn = 0.2 * m / (dt * dt), vr[3] = {v[3 * i] - w[6], v[3 * i + 1] - w[7], v[3 * i + 2] - w[8]}, vn = vr[0] * w[3] + vr[1] * w[4] + vr[2] * w[5], fn = -kn * d - D[D_CDAMP] * 2 * dsqrt(kn * m) * vn;
      if (fn <= 0) continue;
      f8 vt[3], vv = 0;
      for (i4 j = 0; j < 3; j++) { vt[j] = vr[j] - vn * w[3 + j]; vv += vt[j] * vt[j]; }
      vv = dsqrt(vv);
      f8 ff = dmin(w[10] * fn, 0.25 * m * vv / dt);
      for (i4 j = 0; j < 3; j++) { f8 F = fn * w[3 + j] - (vv > 0 ? ff * vt[j] / vv : 0); fc[3 * i + j] += F; imp[j] += F * dt; }
    }
    f8 vw[3] = {w[6], w[7], w[8]};
    for (i4 j = 0; j < 3; j++) w[11 + j] += imp[j];
    if (w[9] > 0) {
      f8 dv = -(imp[0] * w[3] + imp[1] * w[4] + imp[2] * w[5]) / w[9] + (D[D_GX] * w[3] + D[D_GY] * w[4] + D[D_GZ] * w[5]) * dt;
      for (i4 j = 0; j < 3; j++) w[6 + j] += dv * w[3 + j];
    } else D[D_WX] += imp[0] * w[6] + imp[1] * w[7] + imp[2] * w[8];   /* work a driven wall does on the parts */
    /* the other half of the contact work: what the wall itself puts in */
    for (i4 j = 0; j < 3; j++) { D[D_CE] += imp[j] * 0.5 * (vw[j] + w[6 + j]); w[j] += w[6 + j] * dt; }
  }
}

/* ================= loads, springs, ties ================= */
static void outerForces(f8 t, f8 dt) {
  const f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *mc = PTR(f8, I[I_MC]);
  f8 *fe = PTR(f8, I[I_FE]), *fc = PTR(f8, I[I_FC]);
  const u1 *al = PTR(u1, I[I_ALIVE]);
  i4 last = -2; f8 s = 0;
  const i4 *li = PTR(i4, I[I_LOADI]); const f8 *ld = PTR(f8, I[I_LOADD]);
  for (i4 k = 0; k < I[I_NLOAD]; k++) {
    if (li[2 * k + 1] != last) s = table(last = li[2 * k + 1], t);
    f8 *f = fe + 3 * li[2 * k];
    f[0] += s * ld[3 * k]; f[1] += s * ld[3 * k + 1]; f[2] += s * ld[3 * k + 2];
  }
  const i4 *pi = PTR(i4, I[I_PRESSI]); const f8 *pd = PTR(f8, I[I_PRESSD]);
  last = -2;
  for (i4 k = 0; k < I[I_NPRESS]; k++) {
    const i4 *q = pi + 6 * k;
    if (q[5] >= 0 && !al[q[5]]) continue;
    if (q[4] != last) s = table(last = q[4], t);
    f8 a[3], b[3], n[3]; i4 tri = q[3] == q[2];
    for (i4 i = 0; i < 3; i++) { a[i] = x[3 * q[2] + i] - x[3 * q[0] + i]; b[i] = x[3 * q[3] + i] - x[3 * q[1] + i]; }
    n[0] = a[1] * b[2] - a[2] * b[1]; n[1] = a[2] * b[0] - a[0] * b[2]; n[2] = a[0] * b[1] - a[1] * b[0];
    const f8 *c = pd + 4 * k;
    f8 g = -0.5 * s * c[0] / (tri ? 3 : 4);
    if (c[1] != 0 || c[2] != 0 || c[3] != 0) { f8 A = dsqrt(DOT(n, n)); n[0] = -A * c[1]; n[1] = -A * c[2]; n[2] = -A * c[3]; }
    for (i4 e = 0; e < (tri ? 3 : 4); e++) for (i4 i = 0; i < 3; i++) fe[3 * q[e] + i] += g * n[i];
  }
  /* springs and joints between averaged points */
  const i4 *si = PTR(i4, I[I_SPRI]), *pt = PTR(i4, I[I_PTI]); f8 *sd = PTR(f8, I[I_SPRD]); const f8 *pw = PTR(f8, I[I_PTD]);
  for (i4 k = 0; k < I[I_NSPR]; k++) {
    const i4 *q = si + 4 * k; f8 *c = sd + 16 * k, P[2][3], U[2][3], im = 0;     /* c: 0 k, 1 damping, 2 preload, 3 rest length, 4-6 ground, 7-9 starting offset, 10 works in, 11-13 impulse */
    for (i4 e = 0; e < 2; e++) {
      for (i4 i = 0; i < 3; i++) { P[e][i] = q[e] < 0 ? c[4 + i] : 0; U[e][i] = 0; }
      if (q[e] < 0) continue;
      const i4 *g = pt + 2 * q[e], *nd = pt + 2 * I[I_NPT];
      for (i4 z = g[0]; z < g[0] + g[1]; z++) { i4 n = nd[z]; f8 W = pw[z]; im += W * W / mc[n]; for (i4 i = 0; i < 3; i++) { P[e][i] += W * x[3 * n + i]; U[e][i] += W * v[3 * n + i]; } }
    }
    f8 r[3] = {P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]}, u[3] = {U[1][0] - U[0][0], U[1][1] - U[0][1], U[1][2] - U[0][2]}, F[3] = {0, 0, 0};
    if (q[2] == 0) {
      f8 L = dsqrt(DOT(r, r));
      if (L > 1e-12) {
        f8 e = L - c[3], S = c[0] * e + c[2];
        if ((c[10] == 1 && S < 0) || (c[10] == 2 && S > 0)) S = 0; else S += c[1] * DOT(u, r) / L;
        for (i4 i = 0; i < 3; i++) F[i] = S * r[i] / L;
      }
    } else { f8 kk = 0.2 / (im * dt * dt); for (i4 i = 0; i < 3; i++) if (q[3] & (1 << i)) F[i] = kk * (r[i] - c[7 + i]) + 0.1 * u[i] / (im * dt); }
    for (i4 e = 0; e < 2; e++) {
      if (q[e] < 0) continue;
      const i4 *g = pt + 2 * q[e], *nd = pt + 2 * I[I_NPT];
      f8 sg = e ? -1 : 1;
      for (i4 z = g[0]; z < g[0] + g[1]; z++) for (i4 i = 0; i < 3; i++) fc[3 * nd[z] + i] += sg * pw[z] * F[i];
    }
    for (i4 i = 0; i < 3; i++) c[11 + i] += F[i] * dt;
  }
  /* ties that cannot be built in exactly (a node already used by another tie, rigid parts) are held by stiff springs */
  const i4 *ti = PTR(i4, I[I_TIEI]); const f8 *td = PTR(f8, I[I_TIED]);
  for (i4 k = 0; k < I[I_NTIE]; k++) {
    const i4 *q = ti + 7 * k; const f8 *W = td + 8 * k;
    if (q[5] != 1) continue;
    i4 n = q[0]; f8 im = 1 / mc[n], F[3];
    if (q[6] >= 0 && !al[q[6]]) continue;
    for (i4 e = 0; e < 4; e++) im += W[e] * W[e] / mc[q[1 + e]];
    for (i4 i = 0; i < 3; i++) {
      f8 r = x[3 * n + i] - W[4 + i], u = v[3 * n + i];
      for (i4 e = 0; e < 4; e++) { r -= W[e] * x[3 * q[1 + e] + i]; u -= W[e] * v[3 * q[1 + e] + i]; }
      F[i] = -(0.3 * r / (im * dt * dt) + 0.1 * u / (im * dt));
      fc[3 * n + i] += F[i];
      for (i4 e = 0; e < 4; e++) fc[3 * q[1 + e] + i] -= W[e] * F[i];
    }
  }
}

/* ================= rigid bodies ================= */
/* record of 40: 0 mass, 1-3 centre, 4-6 velocity, 7-9 angular momentum, 10-13 quaternion, 14-22 starting inverse inertia, 23-25 spin, 26-28 impulse
   ints of 8: first, count, held translations (bits), held rotations (bits), speed tables for x y z (-1 none) */
static void quatR(const f8 *q, f8 *R) {
  f8 w = q[0], x = q[1], y = q[2], z = q[3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - w * z); R[2] = 2 * (x * z + w * y);
  R[3] = 2 * (x * y + w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - w * x);
  R[6] = 2 * (x * z - w * y); R[7] = 2 * (y * z + w * x); R[8] = 1 - 2 * (x * x + y * y);
}
static void spinOf(const f8 *q, const f8 *Ii, const f8 *L, i4 held, f8 *w) {
  f8 R[9], a[3], b[3];
  quatR(q, R);
  for (i4 i = 0; i < 3; i++) a[i] = R[i] * L[0] + R[3 + i] * L[1] + R[6 + i] * L[2];
  for (i4 i = 0; i < 3; i++) b[i] = Ii[3 * i] * a[0] + Ii[3 * i + 1] * a[1] + Ii[3 * i + 2] * a[2];
  for (i4 i = 0; i < 3; i++) w[i] = held & (1 << i) ? 0 : R[3 * i] * b[0] + R[3 * i + 1] * b[1] + R[3 * i + 2] * b[2];
}
static void turn(const f8 *q, const f8 *w, f8 dt, f8 *o) {
  f8 a = dsqrt(DOT(w, w)) * dt * 0.5, s = 0.5 * dt * (1 - a * a / 6 + a * a * a * a / 120), c = 1 - a * a / 2 + a * a * a * a / 24;
  f8 p[4] = {c, s * w[0], s * w[1], s * w[2]}, n;
  o[0] = p[0] * q[0] - p[1] * q[1] - p[2] * q[2] - p[3] * q[3];
  o[1] = p[0] * q[1] + p[1] * q[0] + p[2] * q[3] - p[3] * q[2];
  o[2] = p[0] * q[2] - p[1] * q[3] + p[2] * q[0] + p[3] * q[1];
  o[3] = p[0] * q[3] + p[1] * q[2] - p[2] * q[1] + p[3] * q[0];
  n = 1 / dsqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2] + o[3] * o[3]);
  for (i4 i = 0; i < 4; i++) o[i] *= n;
}
static f8 rigids(f8 dt, f8 dtm, f8 *ce, f8 *we) {
  f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *vo = PTR(f8, I[I_VO]), *w = PTR(f8, I[I_W]), ke = 0;
  const f8 *fc = PTR(f8, I[I_FC]), *fe = PTR(f8, I[I_FE]), *fi = PTR(f8, I[I_FI]);
  for (i4 b = 0; b < I[I_NRB]; b++) {
    const i4 *r = PTR(i4, I[I_RBI]) + 8 * b, *nd = PTR(i4, I[I_RBN]) + r[0];
    f8 *B = PTR(f8, I[I_RBD]) + 40 * b, *r0 = PTR(f8, I[I_RV]) + 3 * r[0], F[3] = {0, 0, 0}, T[3] = {0, 0, 0}, R[9], q2[4], w1[3], vb[3], L0[3], w0[3];
    for (i4 k = 0; k < r[1]; k++) {
      i4 i = 3 * nd[k];
      f8 f[3] = {fc[i] + fe[i] - fi[i], fc[i + 1] + fe[i + 1] - fi[i + 1], fc[i + 2] + fe[i + 2] - fi[i + 2]}, a[3] = {x[i] - B[1], x[i + 1] - B[2], x[i + 2] - B[3]};
      F[0] += f[0]; F[1] += f[1]; F[2] += f[2];
      T[0] += a[1] * f[2] - a[2] * f[1]; T[1] += a[2] * f[0] - a[0] * f[2]; T[2] += a[0] * f[1] - a[1] * f[0];
    }
    f8 gr[3] = {D[D_GX], D[D_GY], D[D_GZ]};
    for (i4 i = 0; i < 3; i++) {
      vb[i] = B[4 + i]; L0[i] = B[7 + i]; w0[i] = B[23 + i];
      if (r[4 + i] >= 0) { f8 u = (table(r[4 + i], D[D_T] + dt) - table(r[4 + i], D[D_T])) / dt; B[26 + i] += (B[0] * (u - vb[i]) - (F[i] + B[0] * gr[i]) * dtm); D[D_WX] += (B[0] * (u - vb[i]) / dtm - F[i]) * 0.5 * (u + vb[i]) * dt; B[4 + i] = u; }
      else if (r[2] & (1 << i)) { B[26 + i] -= (F[i] + B[0] * gr[i]) * dtm; B[4 + i] = 0; }
      else { B[4 + i] += (F[i] / B[0] + gr[i]) * dtm; D[D_WG] += B[0] * gr[i] * 0.5 * (B[4 + i] + vb[i]) * dt; }
      B[7 + i] = r[3] & (1 << i) ? 0 : B[7 + i] + T[i] * dtm;
    }
    spinOf(B + 10, B + 14, B + 7, r[3], w1);
    turn(B + 10, w1, 0.5 * dt, q2);
    spinOf(q2, B + 14, B + 7, r[3], w1);
    turn(B + 10, w1, dt, B + 10 == q2 ? q2 : q2);
    for (i4 i = 0; i < 4; i++) B[10 + i] = q2[i];
    for (i4 i = 0; i < 3; i++) { B[1 + i] += B[4 + i] * dt; B[23 + i] = w1[i]; ke += 0.5 * B[0] * B[4 + i] * vb[i] + 0.25 * (B[7 + i] * w0[i] + L0[i] * w1[i]); }
    quatR(B + 10, R);
    for (i4 k = 0; k < r[1]; k++) {
      i4 i = 3 * nd[k];
      for (i4 j = 0; j < 3; j++) {
        f8 n = B[1 + j] + R[3 * j] * r0[3 * k] + R[3 * j + 1] * r0[3 * k + 1] + R[3 * j + 2] * r0[3 * k + 2];
        vo[i + j] = v[i + j]; v[i + j] = (n - x[i + j]) / dt; x[i + j] = n; if (w) w[i + j] = w1[j];
        *ce += fc[i + j] * 0.5 * (vo[i + j] + v[i + j]) * dt; *we += fe[i + j] * 0.5 * (vo[i + j] + v[i + j]) * dt;
      }
    }
  }
  return ke;
}

/* ================= failed elements ================= */
static i4 *elemFaces(i4 e, i4 *n) { const i4 *p = PTR(i4, I[I_EFP]); *n = p[e + 1] - p[e]; return PTR(i4, I[I_EFL]) + p[e]; }
static void freeSides(i4 e) {   /* count the open faces of a solid, for the time step of loose elements */
  i4 n, *f = elemFaces(e, &n), k = 0;
  const u1 *st = PTR(u1, I[I_FST]);
  for (i4 i = 0; i < n; i++) if (st[f[i]] == 1 || st[f[i]] == 2) k++;
  for (i4 b = 0; b < I[I_NB]; b++) { const i4 *bi = PTR(i4, I[I_BI]) + B_SIZE * b; if (e >= bi[B_E0] && e < bi[B_E0] + bi[B_NE]) PTR(u1, bi[B_FREE])[e - bi[B_E0]] = (u1)k; }
}
static void erode(void) {
  u1 *st = PTR(u1, I[I_FST]), *flag = PTR(u1, I[I_NODEFLAG]);
  const i4 *fa = PTR(i4, I[I_FA]), *fb = PTR(i4, I[I_FB]);
  i4 *live = PTR(i4, I[I_NODELIVE]);
  f8 *mc = PTR(f8, I[I_MC]), *mi = PTR(f8, I[I_MINV]), *m = PTR(f8, I[I_MASS]), *v = PTR(f8, I[I_V]);
  for (i4 b = 0; b < I[I_NB]; b++) {
    i4 *bi = PTR(i4, I[I_BI]) + B_SIZE * b, npe = bi[B_NPE], nh = bi[B_NH];
    u1 *al = PTR(u1, bi[B_ALIVE]), *fail = PTR(u1, bi[B_FAIL]);
    const i4 *conn = PTR(i4, bi[B_CONN]);
    const f8 *h = PTR(f8, bi[B_HIST]);
    for (i4 e = 0; e < bi[B_NE]; e++) {
      if (!fail[e]) continue;
      fail[e] = 0;
      if (!al[e]) continue;
      al[e] = 0;
      I[I_EROSIONS]++; I[I_NELIVE]--;
      /* its stored and spent energy leaves the internal total */
      f8 ie = bi[B_TYPE] == T_BEAM ? h[e * nh + 6] : h[(e / 2) * nh * 2 + 2 * (bi[B_TYPE] == T_SHL4 || bi[B_TYPE] == T_SHL3 ? 1 : nh - 1) + (e & 1)];
      D[D_IE] -= ie; D[D_ER] += ie;
      i4 n, g = bi[B_E0] + e, *f = elemFaces(g, &n);
      for (i4 i = 0; i < n; i++) {
        i4 q = f[i], other = fa[q] == g ? fb[q] : fa[q];
        if (st[q] == 3) st[q] = 0;
        else if (other >= 0 && PTR(u1, I[I_ALIVE])[other]) st[q] = fa[q] == g ? 2 : 1;
        else st[q] = 0;
      }
      for (i4 i = 0; i < n; i++) { i4 q = f[i], other = fa[q] == g ? fb[q] : fa[q]; if (other >= 0 && PTR(u1, I[I_ALIVE])[other]) freeSides(other); }
      for (i4 i = 0; i < npe; i++) {
        i4 q = conn[e * npe + i];
        if (--live[q] == 0) {
          D[D_ER] += 0.5 * m[q] * (sq(v[3 * q]) + sq(v[3 * q + 1]) + sq(v[3 * q + 2]));
          mc[q] = mi[q] = m[q] = 0; flag[q] |= 4;
          v[3 * q] = v[3 * q + 1] = v[3 * q + 2] = 0;
        }
      }
    }
  }
  needRebuild();
}
/* mass scaling: elements that would push the time step under the asked one get heavier */
static void addMass(f8 lim) {
  f8 *m = PTR(f8, I[I_MASS]), *mi = PTR(f8, I[I_MINV]), *mc = PTR(f8, I[I_MC]), *ir = PTR(f8, I[I_IR]), *iri = PTR(f8, I[I_IRINV]);
  for (i4 b = 0; b < I[I_NB]; b++) {
    i4 *bi = PTR(i4, I[I_BI]) + B_SIZE * b, npe = bi[B_NPE];
    f8 *w2 = PTR(f8, bi[B_W2]), *me = PTR(f8, bi[B_ME]);
    const i4 *conn = PTR(i4, bi[B_CONN]);
    const u1 *al = PTR(u1, bi[B_ALIVE]);
    for (i4 e = 0; e < bi[B_NE]; e++) {
      if (!al[e] || !(w2[e] > lim) || !(w2[e] < 1e200)) continue;
      f8 k = 1.02 * w2[e] / lim, d = me[e] * (k - 1);
      me[e] *= k; D[D_ME] += d; w2[e] /= k;
      for (i4 i = 0; i < npe; i++) {
        i4 n = conn[e * npe + i];
        if (mi[n] <= 0) continue;
        f8 r = d / npe;
        if (I[I_IR]) { ir[n] *= (m[n] + r) / m[n]; if (ir[n] > 0) iri[n] = 1 / ir[n]; }
        m[n] += r; mi[n] = 1 / m[n]; mc[n] += r;
      }
    }
  }
}

/* ================= the loop ================= */
#ifndef CW_NATIVE
static void elements(f8 dt) {
  i4 nn = I[I_NN];
  f8 *fi = PTR(f8, I[I_FI]), *mo = PTR(f8, I[I_MOM]);
  for (i4 i = 0; i < 3 * nn; i++) fi[i] = 0;
  if (mo) for (i4 i = 0; i < 3 * nn; i++) mo[i] = 0;
  g_ie = g_hg = g_w2 = 0;
  if (I[I_NTETN]) {
    f8 *na = PTR(f8, I[I_NVA]), *nb = PTR(f8, I[I_NVB]), *pr = PTR(f8, I[I_NPR]), *kp = PTR(f8, I[I_NVP]);
    const i4 *tn = PTR(i4, I[I_TETNODES]);
    for (i4 k = 0; k < I[I_NTETN]; k++) na[tn[k]] = nb[tn[k]] = 0;
    for (i4 b = 0; b < I[I_NB]; b++) { i4 *bi = PTR(i4, I[I_BI]) + B_SIZE * b; if (bi[B_TYPE] == T_TET4) tetVolumes(bi); }
    for (i4 k = 0; k < I[I_NTETN]; k++) { i4 n = tn[k]; f8 J = nb[n] > 0 ? na[n] / nb[n] : 1, K = kp[n]; pr[n] = K < 0 ? -K * (J - 1) : K * mlog(J > 1e-3 ? J : 1e-3); }   /* K stored negative marks rubber */
  }
  for (i4 b = 0; b < I[I_NB]; b++) {
    const i4 *bi = PTR(i4, I[I_BI]) + B_SIZE * b;
    switch (bi[B_TYPE]) {
      case T_HEX1: hex1(bi, dt); break;
      case T_HEX8: hex8(bi, dt); break;
      case T_TET4: tet4(bi, dt); break;
      case T_SHL4: shell4(bi, dt); break;
      case T_SHL3: shell3(bi, dt); break;
      case T_BEAM: beam2(bi, dt); break;
    }
  }
  D[D_IE] += g_ie; D[D_HG] += g_hg;
}
#endif
static f8 dtOld;
static f8 nextStep(void) {
  f8 s = D[D_SAFETY];
  if (D[D_DTFIX] > 0) { f8 lim = sq(2 * s / D[D_DTFIX]); if (g_w2 > lim) { addMass(lim); g_w2 = lim; } }
  return g_w2 > 0 ? 2 * s / dsqrt(g_w2) : 1e30;
}
EXPORT(init) i4 init(void) {
  D[D_T] = 0; D[D_IE] = D[D_HG] = D[D_CE] = D[D_ER] = D[D_WX] = D[D_WG] = D[D_ME] = 0;
#ifdef CW_NATIVE
  share();
#endif
  if (I[I_CONTACT]) contactInit();
  elements(1e-30);
  D[D_IE] = D[D_HG] = 0;
  f8 dt = dmin(nextStep(), D[D_DTE]);
  D[D_DT] = dt; dtOld = dt;
  return dt > 0 && dt < 1e29 ? 0 : -1;
}
/* run up to maxSteps or until the time passes tStop. Returns steps done, or a negative code: -1 the numbers blew up, -2 the time step collapsed */
EXPORT(run) i4 run(i4 maxSteps, f8 tStop) {
  i4 nn = I[I_NN], n3 = 3 * nn, done = 0;
  f8 *x = PTR(f8, I[I_X]), *v = PTR(f8, I[I_V]), *vo = PTR(f8, I[I_VO]), *fi = PTR(f8, I[I_FI]), *fc = PTR(f8, I[I_FC]), *fe = PTR(f8, I[I_FE]), *m = PTR(f8, I[I_MASS]), *mi = PTR(f8, I[I_MINV]);
  f8 *w = PTR(f8, I[I_W]), *mo = PTR(f8, I[I_MOM]), *iri = PTR(f8, I[I_IRINV]), *ir = PTR(f8, I[I_IR]), *rot = PTR(f8, I[I_ROT]), *rea = PTR(f8, I[I_REACT]);
  const i4 *ti = PTR(i4, I[I_TIEI]), *ci = PTR(i4, I[I_CONI]);
  const f8 *td = PTR(f8, I[I_TIED]), *cn = PTR(f8, I[I_CONN]);
  while (done < maxSteps && D[D_T] < tStop * (1 - 1e-12)) {
    f8 dt = D[D_DT];      /* never cut to land on tStop: a repeating uneven step makes central differences unstable */
    f8 dtm = 0.5 * (dt + dtOld), t = D[D_T], g[3] = {D[D_GX], D[D_GY], D[D_GZ]};
    f8 ce0 = D[D_CE], wx0 = D[D_WX], wg0 = D[D_WG];
    NODES(i, n3) { fc[i] = 0; fe[i] = 0; } NODES_END
    if (I[I_CONTACT]) contactForces(dt);
    walls(dt);
    outerForces(t, dt);
    /* nodes tied to a face hand their forces to it */
    for (i4 k = 0; k < I[I_NTIE]; k++) {
      const i4 *q = ti + 7 * k; const f8 *W = td + 8 * k;
      if (q[5]) continue;
      for (i4 e = 0; e < 4; e++) for (i4 i = 0; i < 3; i++) { fi[3 * q[1 + e] + i] += W[e] * fi[3 * q[0] + i]; fc[3 * q[1 + e] + i] += W[e] * fc[3 * q[0] + i]; fe[3 * q[1 + e] + i] += W[e] * fe[3 * q[0] + i]; }
    }
    f8 damp = 1 - D[D_DAMP] * dtm;
    NODES(i, nn) {
      f8 a = mi[i] * dtm;
      i4 k = 3 * i;
      if (a == 0) continue;
      for (i4 j = 0; j < 3; j++) { vo[k + j] = v[k + j]; v[k + j] = damp * v[k + j] + a * (fc[k + j] + fe[k + j] - fi[k + j]) + g[j] * dtm; }
    }
    NODES_END
    if (w) { NODES(i, n3) { f8 k = iri[i / 3]; if (k != 0) w[i] = damp * w[i] - k * dtm * mo[i]; } NODES_END }
    for (i4 k = 0; k < I[I_NCON]; k++) {
      const i4 *q = ci + 4 * k; const f8 *n = cn + 4 * k;
      f8 *u = (q[2] ? w : v) + 3 * q[0], want = q[1] < 0 ? 0 : n[3] * (table(q[1], t + dt) - table(q[1], t)) / dt, d = want - (u[0] * n[0] + u[1] * n[1] + u[2] * n[2]);
      for (i4 j = 0; j < 3; j++) u[j] += d * n[j];
      if (!q[2]) {
        f8 *o = vo + 3 * q[0], J = m[q[0]] * d;
        if (want != 0) D[D_WX] += J / dtm * 0.5 * (want + o[0] * n[0] + o[1] * n[1] + o[2] * n[2]) * dt;
        if (q[3] >= 0) for (i4 j = 0; j < 3; j++) rea[3 * q[3] + j] += J * n[j];
      } else (void)ir;
    }
    for (i4 k = 0; k < I[I_NTIE]; k++) {
      const i4 *q = ti + 7 * k; const f8 *W = td + 8 * k;
      if (q[5]) continue;
      for (i4 i = 0; i < 3; i++) { f8 s = 0; for (i4 e = 0; e < 4; e++) s += W[e] * v[3 * q[1 + e] + i]; vo[3 * q[0] + i] = v[3 * q[0] + i]; v[3 * q[0] + i] = s; x[3 * q[0] + i] += s * dt; }
      if (w && iri[q[0]] != 0) for (i4 i = 0; i < 3; i++) { f8 s = 0, z = 0; for (i4 e = 0; e < 4; e++) if (iri[q[1 + e]] != 0) { s += W[e] * w[3 * q[1 + e] + i]; z += W[e]; } if (z > 0.99) w[3 * q[0] + i] = s; }
    }
    f8 ce = 0, we = 0, ke = 0, wg = 0, h = 0.5 * dt;
#ifdef CW_NATIVE
    move(dt, g, &ce, &we, &ke, &wg);
#else
    for (i4 i = 0; i < nn; i++) {
      if (mi[i] == 0) continue;
      i4 k = 3 * i;
      f8 a0 = v[k] + vo[k], a1 = v[k + 1] + vo[k + 1], a2 = v[k + 2] + vo[k + 2];
      ce += fc[k] * a0 + fc[k + 1] * a1 + fc[k + 2] * a2;
      we += fe[k] * a0 + fe[k + 1] * a1 + fe[k + 2] * a2;
      ke += m[i] * (v[k] * vo[k] + v[k + 1] * vo[k + 1] + v[k + 2] * vo[k + 2]);
      wg += m[i] * (g[0] * a0 + g[1] * a1 + g[2] * a2);
      x[k] += v[k] * dt; x[k + 1] += v[k + 1] * dt; x[k + 2] += v[k + 2] * dt;
    }
#endif
    ce *= h; we *= h; ke *= 0.5; wg *= h;
    if (w) {
      f8 kr = 0;
      for (i4 i = 0; i < n3; i++) { f8 k = ir[i / 3]; if (k != 0) { rot[i] += w[i] * dt; if (iri[i / 3] != 0) kr += k * w[i] * w[i]; } }
      ke += 0.5 * kr;
    }
    ke += rigids(dt, dtm, &ce, &we);
    D[D_CE] -= ce; D[D_WX] += we; D[D_WG] += wg; D[D_KE] = ke;
    /* all energies at the same instant, the start of this step: work sums run half a step ahead of it */
    D[S_T] = t; D[S_IE] = D[D_IE]; D[S_HG] = D[D_HG]; D[S_CE] = 0.5 * (ce0 + D[D_CE]); D[S_WX] = 0.5 * (wx0 + D[D_WX]); D[S_WG] = 0.5 * (wg0 + D[D_WG]);
    elements(dt);
    if (I[I_ERR] & 1) { I[I_ERR] &= ~1; erode(); }
    D[D_T] = t + dt;
    dtOld = dt;
    done++;
    if (!(ke < 1e200)) return -1;
    if (g_w2 >= 1e299) { D[D_DTE] = g_w2; return -1; }
    f8 nx = nextStep();
    D[D_DT] = dmin(nx, 1.03 * D[D_DT]);
    if (D[D_DT] < D[D_MU]) return -2;       /* smallest step allowed */
  }
  return done;
}
EXPORT(research) void research(void) { needRebuild(); }
