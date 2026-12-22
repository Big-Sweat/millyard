/* Cribwork sparse direct solver kernels: supernodal left-looking LDL^T for real and complex symmetric matrices,
   triangular solves for 1 or 4 right-hand sides.
   Build (see src/build.sh): compiled twice, plain SIMD and relaxed SIMD (fused multiply-add), JS picks one.
     clang --target=wasm32 -O3 -msimd128 -mbulk-memory -nostdlib -ffp-contract=off -Wl,--no-entry -Wl,--import-memory -Wl,--stack-first -Wl,-z,stack-size=131072 -o la.wasm src/la.c
   No libc and no allocator: js/la.js knows every size beforehand, lays the arrays out and passes addresses.

   Storage: supernode s has w columns and w + nb rows, one dense row-major panel (row stride w). The first w rows are the
   diagonal block (unit lower L below the diagonal, D on it), then one row per entry of its row list.
   Row-major means every inner product runs along memory, so the kernels need no packing of the big operand.
   Complex panels are the same with interleaved (re, im) pairs: a complex row is a real row of twice the length, and
   C -= A D B^T becomes a real product once each row of B D is written as two real rows (br, -bi) and (bi, br). */
#include <wasm_simd128.h>
#define EX(n) __attribute__((export_name(#n)))
typedef unsigned int u32;
typedef v128_t V;
#define LD(p) wasm_v128_load(p)
#define ST(p, v) wasm_v128_store(p, v)
#define ADD wasm_f64x2_add
#define SUB wasm_f64x2_sub
#define MUL wasm_f64x2_mul
#define SPL wasm_f64x2_splat
#ifdef __wasm_relaxed_simd__
#define MADD(a, b, c) wasm_f64x2_relaxed_madd(a, b, c)   /* a*b + c */
#define NMADD(a, b, c) wasm_f64x2_relaxed_nmadd(a, b, c) /* c - a*b */
#else
#define MADD(a, b, c) ADD(c, MUL(a, b))
#define NMADD(a, b, c) SUB(c, MUL(a, b))
#endif
#define HI(a, b) wasm_i64x2_shuffle(a, b, 1, 3)
#define LO(a, b) wasm_i64x2_shuffle(a, b, 0, 2)
static inline double absd(double x) { return __builtin_fabs(x); }

/* clang turns simple loops into these */
void *memset(void *d, int c, unsigned long n) { return __builtin_memset(d, c, n); }
void *memcpy(void *d, const void *s, unsigned long n) { return __builtin_memcpy(d, s, n); }

#define KB 256 /* inner length per pass: 4 rows of it stay in the first-level cache */
#define NB 48  /* columns per pass, and the width of a dense block column */
#define TB 16  /* innermost triangular block */

/* packed right operand: columns in pairs, two consecutive k of one column then of the other.
   out[4 rows][n] = A[4 rows][0:k] * B^T */
static void k4x2(const double *a, u32 lda, const double *b, u32 k, double *o, u32 ldo) {
  const double *a1 = a + lda, *a2 = a1 + lda, *a3 = a2 + lda;
  V c00 = SPL(0), c01 = c00, c10 = c00, c11 = c00, c20 = c00, c21 = c00, c30 = c00, c31 = c00;
  u32 q = 0;
  for (; q + 1 < k; q += 2, b += 4) {
    V b0 = LD(b), b1 = LD(b + 2), x = LD(a + q);
    c00 = MADD(x, b0, c00); c01 = MADD(x, b1, c01);
    x = LD(a1 + q); c10 = MADD(x, b0, c10); c11 = MADD(x, b1, c11);
    x = LD(a2 + q); c20 = MADD(x, b0, c20); c21 = MADD(x, b1, c21);
    x = LD(a3 + q); c30 = MADD(x, b0, c30); c31 = MADD(x, b1, c31);
  }
  V r0 = ADD(LO(c00, c01), HI(c00, c01)), r1 = ADD(LO(c10, c11), HI(c10, c11)), r2 = ADD(LO(c20, c21), HI(c20, c21)), r3 = ADD(LO(c30, c31), HI(c30, c31));
  if (q < k) { V bb = LD(b); r0 = MADD(SPL(a[q]), bb, r0); r1 = MADD(SPL(a1[q]), bb, r1); r2 = MADD(SPL(a2[q]), bb, r2); r3 = MADD(SPL(a3[q]), bb, r3); }
  ST(o, r0); ST(o + ldo, r1); ST(o + 2 * ldo, r2); ST(o + 3 * ldo, r3);
}
static void k1x2(const double *a, const double *b, u32 k, double *o) {
  V c0 = SPL(0), c1 = c0; u32 q = 0;
  for (; q + 1 < k; q += 2, b += 4) { V x = LD(a + q); c0 = MADD(x, LD(b), c0); c1 = MADD(x, LD(b + 2), c1); }
  V r = ADD(LO(c0, c1), HI(c0, c1));
  if (q < k) r = MADD(SPL(a[q]), LD(b), r);
  ST(o, r);
}

/* pack rows of B (n rows of length k, stride ldb), column q scaled by d[q*dstep]; n is padded to even with zeros */
static void packB(const double *B, u32 ldb, u32 n, u32 k, const double *d, u32 ds, double *o) {
  for (u32 j = 0; j < n; j += 2) {
    const double *p = B + (unsigned long)j * ldb, *r = j + 1 < n ? p + ldb : 0;
    u32 q = 0;
    for (; q + 1 < k; q += 2, o += 4) { double d0 = d[q * ds], d1 = d[(q + 1) * ds]; o[0] = p[q] * d0; o[1] = p[q + 1] * d1; o[2] = r ? r[q] * d0 : 0; o[3] = r ? r[q + 1] * d1 : 0; }
    if (q < k) { double d0 = d[q * ds]; o[0] = p[q] * d0; o[1] = r ? r[q] * d0 : 0; o += 2; }
  }
}
/* complex: each row of B D becomes the pair (re, -im), (im, re); k and strides count doubles */
static void packBz(const double *B, u32 ldb, u32 n, u32 k, const double *d, u32 ds, double *o) {
  for (u32 j = 0; j < n; j++) {
    const double *p = B + (unsigned long)j * ldb;
    for (u32 q = 0; q < k; q += 2, o += 4) { double dr = d[q * ds], di = d[q * ds + 1], r = p[q] * dr - p[q + 1] * di, i = p[q] * di + p[q + 1] * dr; o[0] = r; o[1] = -i; o[2] = i; o[3] = r; }
  }
}

/* T[row][col] -= A * (packed B)^T for m rows of A.
   rowmap: target row of each A row (0 = consecutive from T), colmap: target column of each B column (0 = consecutive).
   low >= 0: only the lower part is needed, row i of A meets columns 0 .. i + low. */
static void update(const double *A, u32 lda, u32 m, const double *pb, u32 n, u32 k, double *T, u32 ldt, const u32 *rowmap, u32 r0, const u32 *colmap, int low, u32 cz) {
  double buf[4 * (2 * NB + 2)] __attribute__((aligned(16)));
  const u32 ld = 2 * NB + 2, n2 = (n + 1) & ~1u, step = 2 * k; /* doubles per packed column pair */
  for (u32 i = 0; i < m; i += 4) {
    u32 r = m - i < 4 ? m - i : 4, lim = n2;
    const double *a = A + (unsigned long)i * lda;
    if (low >= 0) { u32 c = ((i + r + (u32)low) * (cz ? 2 : 1) + 1) & ~1u; if (c < lim) lim = c; }
    if (r == 4) for (u32 j = 0; j < lim; j += 2) k4x2(a, lda, pb + (unsigned long)(j >> 1) * step, k, buf + j, ld);
    else for (u32 q = 0; q < r; q++) for (u32 j = 0; j < lim; j += 2) k1x2(a + (unsigned long)q * lda, pb + (unsigned long)(j >> 1) * step, k, buf + q * ld + j);
    if (lim > n) lim = n;
    for (u32 q = 0; q < r; q++) {
      double *t = T + (unsigned long)(rowmap ? rowmap[i + q] - r0 : i + q) * ldt, *s = buf + q * ld;
      if (!colmap) { u32 j = 0; for (; j + 1 < lim; j += 2) ST(t + j, SUB(LD(t + j), LD(s + j))); if (j < lim) t[j] -= s[j]; }
      else if (cz) for (u32 j = 0; j < lim; j += 2) { double *u = t + 2 * colmap[j >> 1]; ST(u, SUB(LD(u), LD(s + j))); }
      else for (u32 j = 0; j < lim; j++) t[colmap[j]] -= s[j];
    }
  }
}

/* solver state shared with JS; every field is a 32-bit word, addresses in bytes */
typedef struct {
  u32 n, ns, cz;            /* equations, supernodes, 1 = complex */
  const u32 *fc, *rp, *rows, *px; /* first column, start of row list, row lists, panel start (in doubles) */
  double *L;                /* panels */
  u32 *head, *next, *lpos;  /* pending updates */
  u32 *map;                 /* row -> row inside the current panel */
  double *pack;             /* KB * (2*NB+2) doubles */
  double *dg;               /* diagonal scale of the current supernode, one per column */
  double *tinyOut; u32 ntiny, neg;
  double tol, pert, minp;   /* a pivot below tol counts as zero and becomes pert */
  const unsigned char *force; /* 1 = treat this pivot as zero whatever its value */
} Ctx;

static inline double dot(const double *a, const double *b, u32 n) {
  V s = SPL(0); u32 i = 0;
  for (; i + 1 < n; i += 2) s = MADD(LD(a + i), LD(b + i), s);
  double r = wasm_f64x2_extract_lane(s, 0) + wasm_f64x2_extract_lane(s, 1);
  if (i < n) r += a[i] * b[i];
  return r;
}

/* X[rows][w] with X (L^T) = A for unit lower L, eight rows at a time; leaves X = L*D (not divided yet) */
static void trsm(const double *L, u32 ldl, u32 w, double *X, u32 ldx, u32 m) {
  double t[TB * 8] __attribute__((aligned(16)));
  for (u32 i = 0; i < m; i += 8) {
    u32 r = m - i < 8 ? m - i : 8; double *x = X + (unsigned long)i * ldx;
    if (r < 8) __builtin_memset(t, 0, sizeof t);
    for (u32 q = 0; q < r; q++) for (u32 j = 0; j < w; j++) t[8 * j + q] = x[(unsigned long)q * ldx + j];
    for (u32 j = 1; j < w; j++) {
      const double *l = L + (unsigned long)j * ldl; double *d = t + 8 * j;
      V a = LD(d), b = LD(d + 2), c = LD(d + 4), e = LD(d + 6);
      for (u32 k = 0; k < j; k++) { const double *s = t + 8 * k; V f = SPL(l[k]); a = NMADD(f, LD(s), a); b = NMADD(f, LD(s + 2), b); c = NMADD(f, LD(s + 4), c); e = NMADD(f, LD(s + 6), e); }
      ST(d, a); ST(d + 2, b); ST(d + 4, c); ST(d + 6, e);
    }
    for (u32 q = 0; q < r; q++) for (u32 j = 0; j < w; j++) x[(unsigned long)q * ldx + j] = t[8 * j + q];
  }
}

static double pivot(Ctx *c, double d, u32 col) {
  double a = absd(d);
  if (a < c->minp) c->minp = a;
  /* always replaced by a positive number: then neg stays the inertia of a matrix next to A, and noise is never counted */
  if (!(a > c->tol) || c->force[col]) { if (c->ntiny < c->n) c->tinyOut[c->ntiny++] = col; return c->pert; }
  if (d < 0) c->neg++;
  return d;
}

/* dense LDL^T of one panel: w columns, nr rows (nr >= w), stride w */
static void panel(Ctx *c, double *P, u32 w, u32 nr, u32 col0) {
  double *pk = c->pack, *D = c->dg;
  for (u32 b0 = 0; b0 < w; b0 += NB) {
    u32 b1 = b0 + NB < w ? b0 + NB : w;
    double *R = P + (unsigned long)b0 * w;
    for (u32 k0 = 0; k0 < b0; k0 += KB) {
      u32 k = b0 - k0 < KB ? b0 - k0 : KB;
      packB(R + k0, w, b1 - b0, k, D + k0, 1, pk);
      update(R + k0, w, nr - b0, pk, b1 - b0, k, R + b0, w, 0, 0, 0, 0, 0);
    }
    for (u32 j0 = b0; j0 < b1; j0 += TB) {
      u32 j1 = j0 + TB < b1 ? j0 + TB : b1, tw = j1 - j0;
      double *Q = P + (unsigned long)j0 * w;
      if (j0 > b0) { packB(Q + b0, w, tw, j0 - b0, D + b0, 1, pk); update(Q + b0, w, nr - j0, pk, tw, j0 - b0, Q + j0, w, 0, 0, 0, 0, 0); }
      double *T = Q + j0;
      for (u32 j = 0; j < tw; j++) {
        double *tj = T + (unsigned long)j * w, d = tj[j];
        for (u32 k = 0; k < j; k++) { double l = tj[k] / D[j0 + k]; d -= l * tj[k]; tj[k] = l; }
        D[j0 + j] = tj[j] = d = pivot(c, d, col0 + j0 + j);
        for (u32 i = j + 1; i < tw; i++) { double *ti = T + (unsigned long)i * w, s = ti[j]; for (u32 k = 0; k < j; k++) s -= ti[k] * tj[k]; ti[j] = s; }
      }
      double iv[TB]; for (u32 j = 0; j < tw; j++) iv[j] = 1 / D[j0 + j];
      double *X = T + (unsigned long)tw * w; u32 m = nr - j1;
      trsm(T, w, tw, X, w, m);
      for (u32 i = 0; i < m; i++) { double *x = X + (unsigned long)i * w; u32 j = 0; for (; j + 1 < tw; j += 2) ST(x + j, MUL(LD(x + j), LD(iv + j))); if (j < tw) x[j] *= iv[j]; }
    }
  }
}

/* complex version: strides and widths in complex numbers */
static void panelz(Ctx *c, double *P, u32 w, u32 nr, u32 col0) {
  double *pk = c->pack, *D = c->dg; const u32 w2 = 2 * w, ZB = NB / 2, ZK = KB / 2;
  for (u32 b0 = 0; b0 < w; b0 += ZB) {
    u32 b1 = b0 + ZB < w ? b0 + ZB : w, tw = b1 - b0;
    double *R = P + (unsigned long)b0 * w2, *T = R + 2 * b0;
    for (u32 k0 = 0; k0 < b0; k0 += ZK) {
      u32 k = b0 - k0 < ZK ? b0 - k0 : ZK;
      packBz(R + 2 * k0, w2, tw, 2 * k, D + 2 * k0, 1, pk);
      update(R + 2 * k0, w2, nr - b0, pk, 2 * tw, 2 * k, T, w2, 0, 0, 0, 0, 1);
    }
    for (u32 j = 0; j < tw; j++) {
      double *tj = T + (unsigned long)j * w2, *d = tj + 2 * j;
      for (u32 k = 0; k < j; k++) { double *e = D + 2 * (b0 + k), g = 1 / (e[0] * e[0] + e[1] * e[1]), a = tj[2 * k], b = tj[2 * k + 1], lr = (a * e[0] + b * e[1]) * g, li = (b * e[0] - a * e[1]) * g; d[0] -= lr * a - li * b; d[1] -= lr * b + li * a; tj[2 * k] = lr; tj[2 * k + 1] = li; }
      double m = __builtin_sqrt(d[0] * d[0] + d[1] * d[1]);
      if (m < c->minp) c->minp = m;
      if (!(m > c->tol)) { if (c->ntiny < c->n) c->tinyOut[c->ntiny++] = col0 + b0 + j; d[0] = c->pert; d[1] = 0; }
      D[2 * (b0 + j)] = d[0]; D[2 * (b0 + j) + 1] = d[1];
      for (u32 i = j + 1; i < nr - b0; i++) { /* rows below, still times D */
        double *ti = T + (unsigned long)i * w2; double sr = ti[2 * j], si = ti[2 * j + 1];
        for (u32 k = 0; k < j; k++) { double a = ti[2 * k], b = ti[2 * k + 1], lr = tj[2 * k], li = tj[2 * k + 1]; sr -= a * lr - b * li; si -= a * li + b * lr; }
        ti[2 * j] = sr; ti[2 * j + 1] = si;
      }
    }
    for (u32 j = 0; j < tw; j++) { double *e = D + 2 * (b0 + j), g = 1 / (e[0] * e[0] + e[1] * e[1]), ir = e[0] * g, ii = -e[1] * g; for (u32 i = tw; i < nr - b0; i++) { double *t = T + (unsigned long)i * w2 + 2 * j, a = t[0], b = t[1]; t[0] = a * ir - b * ii; t[1] = a * ii + b * ir; } }
  }
}

/* factor supernodes s0 .. s1-1 (all earlier ones done) */
EX(factor) void factor(Ctx *c, u32 s0, u32 s1) {
  const u32 *fc = c->fc, *rp = c->rp, *rows = c->rows, *px = c->px, cz = c->cz, z = cz ? 2 : 1, nbc = cz ? NB / 2 : NB, kbc = cz ? KB / 2 : KB;
  for (u32 s = s0; s < s1; s++) {
    const u32 c0 = fc[s], c1 = fc[s + 1], w = c1 - c0, nb = rp[s + 1] - rp[s]; const u32 *rs = rows + rp[s];
    double *P = c->L + px[s];
    if (c->head[s] != ~0u) for (u32 i = 0; i < nb; i++) c->map[rs[i]] = w + i;
    for (u32 d = c->head[s], dn; d != ~0u; d = dn) {
      dn = c->next[d];
      const u32 dw = fc[d + 1] - fc[d], dnb = rp[d + 1] - rp[d], p1 = c->lpos[d]; const u32 *rd = rows + rp[d];
      u32 p2 = p1 + 1; while (p2 < dnb && rd[p2] < c1) p2++;
      const u32 m = dnb - p1, n = p2 - p1, lda = dw * z;
      const double *A = c->L + px[d] + (unsigned long)(dw + p1) * lda, *Dd = c->L + px[d];
      /* relative rows: own columns first, then the row list */
      u32 *rel = c->map + c->n; /* scratch of length >= m */
      for (u32 i = 0; i < n; i++) rel[i] = rd[p1 + i] - c0;
      for (u32 i = n; i < m; i++) rel[i] = c->map[rd[p1 + i]];
      const u32 contig = rel[n - 1] - rel[0] == n - 1;
      for (u32 k0 = 0; k0 < dw; k0 += kbc) {
        const u32 k = dw - k0 < kbc ? dw - k0 : kbc;
        double dd[KB + 2]; /* the diagonal D of the updating supernode */
        for (u32 q = 0; q < k; q++) { const double *e = Dd + (unsigned long)(k0 + q) * (lda + z); dd[q * z] = e[0]; if (cz) dd[q * z + 1] = e[1]; }
        for (u32 j0 = 0; j0 < n; j0 += nbc) {
          const u32 jn = n - j0 < nbc ? n - j0 : nbc; const double *B = A + (unsigned long)j0 * lda + k0 * z;
          if (cz) packBz(B, lda, jn, 2 * k, dd, 1, c->pack); else packB(B, lda, jn, k, dd, 1, c->pack);
          update(B, lda, m - j0, c->pack, jn * z, k * z, contig ? P + (unsigned long)(rel[0] + j0) * z : P, w * z, rel + j0, 0, contig ? 0 : rel + j0, 0, cz);
        }
      }
      if (p2 < dnb) { /* hand on to the next supernode this one touches */
        c->lpos[d] = p2; u32 r = rd[p2], lo = s + 1, hi = c->ns - 1;
        while (lo < hi) { u32 h = (lo + hi + 1) >> 1; if (fc[h] <= r) lo = h; else hi = h - 1; }
        c->next[d] = c->head[lo]; c->head[lo] = d;
      }
    }
    if (cz) panelz(c, P, w, w + nb, c0); else panel(c, P, w, w + nb, c0);
    if (nb) { u32 r = rs[0], lo = s + 1, hi = c->ns - 1; while (lo < hi) { u32 h = (lo + hi + 1) >> 1; if (fc[h] <= r) lo = h; else hi = h - 1; } c->lpos[s] = 0; c->next[s] = c->head[lo]; c->head[lo] = s; }
  }
}

/* x := solution, x in the new numbering. what: 1 = L, 2 = D, 4 = L', 7 = all.
   Only supernodes sa .. sb-1 take part (0 .. ns for a full solve, a subtree for its own null vectors). */
EX(solve1) void solve1(Ctx *c, double *x, u32 what, u32 sa, u32 sb) {
  const u32 *fc = c->fc, *rp = c->rp, *rows = c->rows, *px = c->px;
  if (what & 1) for (u32 s = sa; s < sb; s++) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P = c->L + px[s]; double *y = x + fc[s];
    for (u32 i = 1; i < w; i++) y[i] -= dot(P + (unsigned long)i * w, y, i);
    P += (unsigned long)w * w; u32 i = 0;
    for (; i + 3 < nb; i += 4, P += 4 * (unsigned long)w) {
      const double *p1 = P + w, *p2 = p1 + w, *p3 = p2 + w; V a = SPL(0), b = a, d = a, e = a; u32 k = 0;
      for (; k + 1 < w; k += 2) { V v = LD(y + k); a = MADD(LD(P + k), v, a); b = MADD(LD(p1 + k), v, b); d = MADD(LD(p2 + k), v, d); e = MADD(LD(p3 + k), v, e); }
      V u = ADD(LO(a, b), HI(a, b)), t = ADD(LO(d, e), HI(d, e)); double z = k < w ? y[k] : 0, q0 = 0, q1 = 0, q2 = 0, q3 = 0;
      if (k < w) { q0 = P[k] * z; q1 = p1[k] * z; q2 = p2[k] * z; q3 = p3[k] * z; }
      x[r[i]] -= wasm_f64x2_extract_lane(u, 0) + q0; x[r[i + 1]] -= wasm_f64x2_extract_lane(u, 1) + q1; x[r[i + 2]] -= wasm_f64x2_extract_lane(t, 0) + q2; x[r[i + 3]] -= wasm_f64x2_extract_lane(t, 1) + q3;
    }
    for (; i < nb; i++, P += w) x[r[i]] -= dot(P, y, w);
  }
  if (what & 4) for (u32 s = sb; s-- > sa;) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P0 = c->L + px[s], *P = P0 + (unsigned long)w * w; double *y = x + fc[s];
    if (what & 2) for (u32 i = 0; i < w; i++) y[i] /= P0[(unsigned long)i * w + i];
    u32 i = 0;
    for (; i + 3 < nb; i += 4, P += 4 * (unsigned long)w) {
      const double *p1 = P + w, *p2 = p1 + w, *p3 = p2 + w; double z0 = x[r[i]], z1 = x[r[i + 1]], z2 = x[r[i + 2]], z3 = x[r[i + 3]]; V a = SPL(z0), b = SPL(z1), d = SPL(z2), e = SPL(z3); u32 k = 0;
      for (; k + 1 < w; k += 2) ST(y + k, NMADD(LD(p3 + k), e, NMADD(LD(p2 + k), d, NMADD(LD(p1 + k), b, NMADD(LD(P + k), a, LD(y + k))))));
      if (k < w) y[k] -= P[k] * z0 + p1[k] * z1 + p2[k] * z2 + p3[k] * z3;
    }
    for (; i < nb; i++, P += w) { double z = x[r[i]]; V a = SPL(z); u32 k = 0; for (; k + 1 < w; k += 2) ST(y + k, NMADD(LD(P + k), a, LD(y + k))); if (k < w) y[k] -= P[k] * z; }
    for (u32 j = w; j-- > 1;) { const double *p = P0 + (unsigned long)j * w; double z = y[j]; V a = SPL(z); u32 k = 0; for (; k + 1 < j; k += 2) ST(y + k, NMADD(LD(p + k), a, LD(y + k))); if (k < j) y[k] -= p[k] * z; }
  }
}

/* four right-hand sides, interleaved: x[4*i + k] */
EX(solve4) void solve4(Ctx *c, double *x) {
  const u32 *fc = c->fc, *rp = c->rp, *rows = c->rows, *px = c->px, ns = c->ns;
  for (u32 s = 0; s < ns; s++) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P = c->L + px[s]; double *y = x + 4 * (unsigned long)fc[s];
    for (u32 i = 1; i < w + nb; i++) {
      const double *p = P + (unsigned long)i * w; double *t = i < w ? y + 4 * i : x + 4 * (unsigned long)r[i - w]; const u32 m = i < w ? i : w;
      V a = LD(t), b = LD(t + 2), a1 = SPL(0), b1 = a1; u32 k = 0;
      for (; k + 1 < m; k += 2) { const double *q = y + 4 * k; V l = SPL(p[k]), g = SPL(p[k + 1]); a = NMADD(l, LD(q), a); b = NMADD(l, LD(q + 2), b); a1 = NMADD(g, LD(q + 4), a1); b1 = NMADD(g, LD(q + 6), b1); }
      if (k < m) { V l = SPL(p[k]); a = NMADD(l, LD(y + 4 * k), a); b = NMADD(l, LD(y + 4 * k + 2), b); }
      ST(t, ADD(a, a1)); ST(t + 2, ADD(b, b1));
    }
  }
  for (u32 s = ns; s-- > 0;) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P = c->L + px[s]; double *y = x + 4 * (unsigned long)fc[s];
    for (u32 i = 0; i < w; i++) { V g = SPL(1 / P[(unsigned long)i * w + i]); ST(y + 4 * i, MUL(LD(y + 4 * i), g)); ST(y + 4 * i + 2, MUL(LD(y + 4 * i + 2), g)); }
    for (u32 i = w + nb; i-- > 1;) {
      const double *p = P + (unsigned long)i * w, *t = i < w ? y + 4 * i : x + 4 * (unsigned long)r[i - w]; const u32 m = i < w ? i : w; V a = LD(t), b = LD(t + 2);
      for (u32 k = 0; k < m; k++) { double *q = y + 4 * k; V l = SPL(p[k]); ST(q, NMADD(l, a, LD(q))); ST(q + 2, NMADD(l, b, LD(q + 2))); }
    }
  }
}

/* complex right-hand side, interleaved */
EX(solvez) void solvez(Ctx *c, double *x) {
  const u32 *fc = c->fc, *rp = c->rp, *rows = c->rows, *px = c->px, ns = c->ns;
  for (u32 s = 0; s < ns; s++) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P = c->L + px[s]; double *y = x + 2 * (unsigned long)fc[s];
    for (u32 i = 1; i < w + nb; i++) {
      const double *p = P + 2 * (unsigned long)i * w; double *t = i < w ? y + 2 * i : x + 2 * (unsigned long)r[i - w]; const u32 m = i < w ? i : w;
      V a = SPL(0), b = a; /* a: (pr*yr, pi*yi), b: (pr*yi, pi*yr) */
      for (u32 k = 0; k < m; k++) { V u = LD(p + 2 * k), v = LD(y + 2 * k); a = MADD(u, v, a); b = MADD(u, wasm_i64x2_shuffle(v, v, 1, 0), b); }
      t[0] -= wasm_f64x2_extract_lane(a, 0) - wasm_f64x2_extract_lane(a, 1); t[1] -= wasm_f64x2_extract_lane(b, 0) + wasm_f64x2_extract_lane(b, 1);
    }
  }
  for (u32 s = ns; s-- > 0;) {
    const u32 w = fc[s + 1] - fc[s], nb = rp[s + 1] - rp[s], *r = rows + rp[s]; const double *P = c->L + px[s]; double *y = x + 2 * (unsigned long)fc[s];
    for (u32 i = 0; i < w; i++) { const double *e = P + 2 * ((unsigned long)i * w + i); double g = 1 / (e[0] * e[0] + e[1] * e[1]), a = y[2 * i], b = y[2 * i + 1]; y[2 * i] = (a * e[0] + b * e[1]) * g; y[2 * i + 1] = (b * e[0] - a * e[1]) * g; }
    for (u32 i = w + nb; i-- > 1;) {
      const double *p = P + 2 * (unsigned long)i * w, *t = i < w ? y + 2 * i : x + 2 * (unsigned long)r[i - w]; const u32 m = i < w ? i : w; V tr = SPL(t[0]), ti = wasm_f64x2_make(-t[1], t[1]);
      for (u32 k = 0; k < m; k++) { V u = LD(p + 2 * k), q = LD(y + 2 * k); q = NMADD(u, tr, q); q = NMADD(wasm_i64x2_shuffle(u, u, 1, 0), ti, q); ST(y + 2 * k, q); }
    }
  }
}

/* ================= iterative solver kernels =================
   Symmetric matrix in 3x3 blocks, lower triangle by block columns: rows idx[ptr[j]..] rising, the diagonal block first.
   A block holds its 9 numbers column after column. Preconditioner: block incomplete Cholesky on the same pattern, in single
   precision (half the memory traffic, and all a preconditioner needs). */
typedef const u32 *I;
#define X0(v) wasm_f64x2_extract_lane(v, 0)
#define X1(v) wasm_f64x2_extract_lane(v, 1)

EX(bmul) void bmul(u32 nb, I ptr, I idx, const double *A, const double *x, double *y) {
  for (u32 i = 0; i < 3 * nb; i++) y[i] = 0;
  for (u32 j = 0; j < nb; j++) {
    const double *xj = x + 3 * j; const double a = xj[0], b = xj[1], c = xj[2]; const V va = SPL(a), vb = SPL(b), vc = SPL(c);
    u32 p = ptr[j], e = ptr[j + 1]; const double *B = A + 9 * (unsigned long)p;
    double s0 = B[0] * a + B[3] * b + B[6] * c, s1 = B[1] * a + B[4] * b + B[7] * c, s2 = B[2] * a + B[5] * b + B[8] * c; V s = SPL(0);
    for (p++, B += 9; p < e; p++, B += 9) {
      double *yi = y + 3 * idx[p]; const double *xi = x + 3 * idx[p]; const V c0 = LD(B), c1 = LD(B + 3), c2 = LD(B + 6), xx = LD(xi), z = SPL(xi[2]);
      ST(yi, MADD(c0, va, MADD(c1, vb, MADD(c2, vc, LD(yi)))));
      yi[2] += B[2] * a + B[5] * b + B[8] * c;
      V m0 = MUL(c0, xx), m1 = MUL(c1, xx), m2 = MUL(c2, xx);
      s = ADD(s, ADD(LO(m0, m1), HI(m0, m1))); s = MADD(wasm_f64x2_make(B[2], B[5]), z, s);
      s2 += X0(m2) + X1(m2) + B[8] * xi[2];
    }
    y[3 * j] += s0 + X0(s); y[3 * j + 1] += s1 + X1(s); y[3 * j + 2] += s2;
  }
}

/* incomplete factor of g*A with the diagonal raised by shift. Di: inverse of each diagonal factor, 3 columns of 4.
   Returns 0, or 1 + the block whose pivot broke down. */
EX(bic) u32 bic(u32 nb, I ptr, I idx, const double *A, float *L, float *Di, double g, double shift) {
  const unsigned long N = 9 * (unsigned long)ptr[nb];
  for (unsigned long q = 0; q < N; q++) L[q] = (float)(A[q] * g);
  for (u32 k = 0; k < nb; k++) {
    const u32 p0 = ptr[k], e = ptr[k + 1]; float *D = L + 9 * (unsigned long)p0; const double *O = A + 9 * (unsigned long)p0;
    const double lo = 2e-3;
    double d0 = D[0] + shift * O[0] * g; if (!(d0 > lo * O[0] * g)) return k + 1;
    double l00 = __builtin_sqrt(d0), i0 = 1 / l00, l10 = D[1] * i0, l20 = D[2] * i0;
    double d1 = D[4] + shift * O[4] * g - l10 * l10; if (!(d1 > lo * O[4] * g)) return k + 1;
    double l11 = __builtin_sqrt(d1), i1 = 1 / l11, l21 = (D[5] - l20 * l10) * i1;
    double d2 = D[8] + shift * O[8] * g - l20 * l20 - l21 * l21; if (!(d2 > lo * O[8] * g)) return k + 1;
    double i2 = 1 / __builtin_sqrt(d2), m10 = -l10 * i0 * i1, m21 = -l21 * i1 * i2, m20 = (l10 * l21 * i1 - l20) * i0 * i2;
    float *I3 = Di + 12 * k;
    I3[0] = i0; I3[1] = m10; I3[2] = m20; I3[3] = 0; I3[4] = 0; I3[5] = i1; I3[6] = m21; I3[7] = 0; I3[8] = I3[9] = 0; I3[10] = i2; I3[11] = 0;
    /* column of L: B := B * inv(Lkk)' */
    for (u32 p = p0 + 1; p < e; p++) { float *B = L + 9 * (unsigned long)p; for (int r = 0; r < 3; r++) { double a = B[r], b = B[r + 3], c = B[r + 6]; B[r] = a * i0; B[r + 3] = a * m10 + b * i1; B[r + 6] = a * m20 + b * m21 + c * i2; } }
    for (u32 pj = p0 + 1; pj < e; pj++) {
      const u32 j = idx[pj]; u32 q = ptr[j]; const u32 qe = ptr[j + 1]; const float *J = L + 9 * (unsigned long)pj;
      const V j0 = wasm_f32x4_make(J[0], J[1], J[2], 0), j1 = wasm_f32x4_make(J[3], J[4], J[5], 0), j2 = wasm_f32x4_make(J[6], J[7], J[8], 0);
      for (u32 pi = pj; pi < e; pi++) {
        const u32 i = idx[pi];
        while (q < qe && idx[q] < i) q++;
        if (q == qe) break;
        if (idx[q] != i) continue;
        const float *K = L + 9 * (unsigned long)pi; float *C = L + 9 * (unsigned long)q;
        const V k0 = LD(K), k1 = LD(K + 3), k2 = wasm_f32x4_make(K[6], K[7], K[8], 0);
#define CL(o, t) wasm_f32x4_sub(o, wasm_f32x4_add(wasm_f32x4_mul(k0, wasm_i32x4_shuffle(j0, j0, t, t, t, t)), wasm_f32x4_add(wasm_f32x4_mul(k1, wasm_i32x4_shuffle(j1, j1, t, t, t, t)), wasm_f32x4_mul(k2, wasm_i32x4_shuffle(j2, j2, t, t, t, t)))))
        V r0 = CL(LD(C), 0), r1 = CL(LD(C + 3), 1), r2 = CL(wasm_f32x4_make(C[6], C[7], C[8], 0), 2);
        wasm_v128_store64_lane(C, r0, 0); C[2] = wasm_f32x4_extract_lane(r0, 2); wasm_v128_store64_lane(C + 3, r1, 0); C[5] = wasm_f32x4_extract_lane(r1, 2); wasm_v128_store64_lane(C + 6, r2, 0); C[8] = wasm_f32x4_extract_lane(r2, 2);
      }
    }
  }
  return 0;
}

/* z = sout * (L L')^-1 (sin * r); t: 4 floats per block of scratch */
EX(bsolve) void bsolve(u32 nb, I ptr, I idx, const float *L, const float *Di, const double *r, double *z, float *t, double sin, double sout) {
#define F4(a, b, c) wasm_f32x4_add(a, wasm_f32x4_mul(b, c))
#define S4(v, k) wasm_i32x4_shuffle(v, v, k, k, k, k)
  for (u32 i = 0; i < nb; i++) { t[4 * i] = (float)(r[3 * i] * sin); t[4 * i + 1] = (float)(r[3 * i + 1] * sin); t[4 * i + 2] = (float)(r[3 * i + 2] * sin); t[4 * i + 3] = 0; }
  for (u32 j = 0; j < nb; j++) {
    const float *D = Di + 12 * j; V v = LD(t + 4 * j);
    v = F4(F4(wasm_f32x4_mul(LD(D), S4(v, 0)), LD(D + 4), S4(v, 1)), LD(D + 8), S4(v, 2));
    ST(t + 4 * j, v);
    const V a = wasm_f32x4_neg(S4(v, 0)), b = wasm_f32x4_neg(S4(v, 1)), c = wasm_f32x4_neg(S4(v, 2)); const float *B = L + 9 * (unsigned long)(ptr[j] + 1);
    for (u32 p = ptr[j] + 1, e = ptr[j + 1]; p < e; p++, B += 9) { float *y = t + 4 * idx[p]; ST(y, F4(F4(F4(LD(y), LD(B), a), LD(B + 3), b), LD(B + 6), c)); } /* the 4th lane is junk and never used */
  }
  for (u32 j = nb; j-- > 0;) {
    V s0 = wasm_f32x4_splat(0), s1 = s0, s2 = s0; const float *B = L + 9 * (unsigned long)(ptr[j] + 1);
    for (u32 p = ptr[j] + 1, e = ptr[j + 1]; p < e; p++, B += 9) { V y = LD(t + 4 * idx[p]); s0 = F4(s0, LD(B), y); s1 = F4(s1, LD(B + 3), y); s2 = F4(s2, LD(B + 6), y); }
#define H3(v) (wasm_f32x4_extract_lane(v, 0) + wasm_f32x4_extract_lane(v, 1) + wasm_f32x4_extract_lane(v, 2))
    float a = t[4 * j] - H3(s0), b = t[4 * j + 1] - H3(s1), c = t[4 * j + 2] - H3(s2); const float *D = Di + 12 * j;
    a = D[0] * a + D[1] * b + D[2] * c; b = D[5] * b + D[6] * c; c = D[10] * c;
    t[4 * j] = a; t[4 * j + 1] = b; t[4 * j + 2] = c; t[4 * j + 3] = 0;
    z[3 * j] = a * sout; z[3 * j + 1] = b * sout; z[3 * j + 2] = c * sout;
  }
}

/* coarse grid transfer: T has 6 numbers per equation, agg the coarse block of each vertex */
EX(restr) void restr(u32 nb, I agg, const double *T, const double *r, double *c) {
  for (u32 i = 0; i < nb; i++, T += 18, r += 3) { double *o = c + 6 * agg[i]; const V a = SPL(r[0]), b = SPL(r[1]), d = SPL(r[2]); for (u32 k = 0; k < 6; k += 2) ST(o + k, MADD(LD(T + k), a, MADD(LD(T + 6 + k), b, MADD(LD(T + 12 + k), d, LD(o + k))))); }
}
EX(prol) void prol(u32 nb, I agg, const double *T, const double *c, double *z) {
  for (u32 i = 0; i < nb; i++, T += 18, z += 3) { const double *u = c + 6 * agg[i]; z[0] += dot(T, u, 6); z[1] += dot(T + 6, u, 6); z[2] += dot(T + 12, u, 6); }
}
EX(vdot) double vdot(u32 n, const double *a, const double *b) {
  V s = SPL(0), t = s; u32 i = 0;
  for (; i + 3 < n; i += 4) { s = MADD(LD(a + i), LD(b + i), s); t = MADD(LD(a + i + 2), LD(b + i + 2), t); }
  s = ADD(s, t); double r = X0(s) + X1(s);
  for (; i < n; i++) r += a[i] * b[i];
  return r;
}
/* y = a*x + b*y + c*z */
EX(vsum) void vsum(u32 n, double *y, double a, const double *x, double b, double c, const double *z) {
  V va = SPL(a), vb = SPL(b), vc = SPL(c); u32 i = 0;
  for (; i + 1 < n; i += 2) ST(y + i, MADD(va, LD(x + i), MADD(vb, LD(y + i), MUL(vc, LD(z + i)))));
  for (; i < n; i++) y[i] = a * x[i] + b * y[i] + c * z[i];
}
