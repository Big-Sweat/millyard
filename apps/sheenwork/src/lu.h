/* Dense complex kernels, included twice by wave.c: once for single precision, once for double.
   R real type, W numbers in a vector register, F(name) adds the suffix. Matrices are row-major with (re, im) pairs; every ld counts complex numbers.
   The inner loop works on 4 rows by W columns with real and imaginary parts held apart, which needs no shuffling until the answer is stored. */
#define MR 4

EX u32 F(width)(void) { return W; }
/* A, m rows by k: for each column of the strip, 4 rows of (re, im) */
EX void F(packA)(const R *a, u32 lda, u32 m, u32 k, R *o) {
  for (u32 i = 0; i < m; i += MR) for (u32 q = 0; q < k; q++, o += 2 * MR) for (u32 r = 0; r < MR; r++) { int in = i + r < m; const R *p = a + 2 * ((i + r) * lda + q); o[2 * r] = in ? p[0] : 0; o[2 * r + 1] = in ? p[1] : 0; }
}
/* B, k rows by n: for each row, W real parts then W imaginary parts */
EX void F(packB)(const R *b, u32 ldb, u32 k, u32 n, R *o) {
  for (u32 j = 0; j < n; j += W) { u32 w = n - j < W ? n - j : W; for (u32 q = 0; q < k; q++, o += 2 * W) { const R *p = b + 2 * (q * ldb + j); for (u32 c = 0; c < W; c++) { o[c] = c < w ? p[2 * c] : 0; o[W + c] = c < w ? p[2 * c + 1] : 0; } } }
}
static inline void F(kern)(const R *a, const R *b, u32 k, R *c, u32 ldc) {
  V r0 = SPL(0), i0 = r0, r1 = r0, i1 = r0, r2 = r0, i2 = r0, r3 = r0, i3 = r0;
  for (u32 q = 0; q < k; q++, a += 2 * MR, b += 2 * W) {
    V x = LD(b), y = LD(b + W), t;
    t = LDS(a); r0 = MADD(t, x, r0); i0 = MADD(t, y, i0); t = LDS(a + 1); r0 = NMADD(t, y, r0); i0 = MADD(t, x, i0);
    t = LDS(a + 2); r1 = MADD(t, x, r1); i1 = MADD(t, y, i1); t = LDS(a + 3); r1 = NMADD(t, y, r1); i1 = MADD(t, x, i1);
    t = LDS(a + 4); r2 = MADD(t, x, r2); i2 = MADD(t, y, i2); t = LDS(a + 5); r2 = NMADD(t, y, r2); i2 = MADD(t, x, i2);
    t = LDS(a + 6); r3 = MADD(t, x, r3); i3 = MADD(t, y, i3); t = LDS(a + 7); r3 = NMADD(t, y, r3); i3 = MADD(t, x, i3);
  }
#define OUT(r, i, n) { R *p = c + 2 * (n) * ldc; ST(p, SUB(LD(p), LOW(r, i))); ST(p + W, SUB(LD(p + W), HIGH(r, i))); }
  OUT(r0, i0, 0) OUT(r1, i1, 1) OUT(r2, i2, 2) OUT(r3, i3, 3)
#undef OUT
}
/* C -= A B from packed pieces */
EX void F(run)(const R *a, const R *b, u32 m, u32 n, u32 k, R *c, u32 ldc) {
  R t[2 * MR * W] __attribute__((aligned(16)));
  for (u32 j = 0; j < n; j += W) for (u32 i = 0; i < m; i += MR) {
    const R *pa = a + 2 * (unsigned long)i * k, *pb = b + 2 * (unsigned long)j * k; R *q = c + 2 * (i * ldc + j); u32 h = m - i, w = n - j;
    if (h >= MR && w >= W) { F(kern)(pa, pb, k, q, ldc); continue; }
    if (h > MR) h = MR; if (w > W) w = W; for (u32 x = 0; x < 2 * MR * W; x++) t[x] = 0; F(kern)(pa, pb, k, t, W);
    for (u32 r = 0; r < h; r++) for (u32 x = 0; x < 2 * w; x++) q[2 * r * ldc + x] += t[2 * r * W + x];
  }
}
/* y -= (lr + j li) x over n complex numbers */
static inline void F(axpy)(R lr, R li, const R *x, R *y, u32 n) {
  V a = SPL(lr), b = MUL(SPL(li), SIGN); u32 i = 0, e = 2 * n; // (lr xr - li xi, lr xi + li xr)
  for (; i + W <= e; i += W) { V v = LD(x + i); ST(y + i, SUB(LD(y + i), ADD(MUL(a, v), MUL(b, SWAP(v))))); }
  for (; i < e; i += 2) { R r = x[i], s = x[i + 1]; y[i] -= lr * r - li * s; y[i + 1] -= lr * s + li * r; }
}
/* one column of a panel: rows of width w, pivot row p. Leaves the multipliers in place and returns the row with the largest next entry, its size squared in big[0] */
EX u32 F(elim)(R *a, u32 rows, u32 w, u32 j, const R *p, double *big) {
  double dr = p[2 * j], di = p[2 * j + 1], q = 1 / (dr * dr + di * di), pr = dr * q, pi = -di * q, m = -1; u32 at = 0;
  for (u32 i = 0; i < rows; i++, a += 2 * w) { double xr = a[2 * j], xi = a[2 * j + 1]; R lr = xr * pr - xi * pi, li = xr * pi + xi * pr; a[2 * j] = lr; a[2 * j + 1] = li; if (j + 1 < w) { F(axpy)(lr, li, p + 2 * (j + 1), a + 2 * (j + 1), w - j - 1); double v = (double)a[2 * j + 2] * a[2 * j + 2] + (double)a[2 * j + 3] * a[2 * j + 3]; if (v > m) { m = v; at = i; } } }
  *big = m; return at;
}
EX u32 F(peak)(const R *a, u32 rows, u32 w, double *big) { double m = -1; u32 at = 0; for (u32 i = 0; i < rows; i++, a += 2 * w) { double v = (double)a[0] * a[0] + (double)a[1] * a[1]; if (v > m) { m = v; at = i; } } *big = m; return at; }
/* B = L^-1 B, L unit lower k by k; and B = U^-1 B.  pa, pb: room for packing */
#define TB 16
EX void F(lower)(const R *l, u32 ldl, u32 k, R *b, u32 ldb, u32 n, R *pa, R *pb) {
  for (u32 s = 0; s < k; s += TB) { u32 e = s + TB < k ? s + TB : k; for (u32 i = s + 1; i < e; i++) for (u32 j = s; j < i; j++) F(axpy)(l[2 * (i * ldl + j)], l[2 * (i * ldl + j) + 1], b + 2 * j * ldb, b + 2 * i * ldb, n);
    if (e < k) { F(packA)(l + 2 * (e * ldl + s), ldl, k - e, e - s, pa); F(packB)(b + 2 * s * ldb, ldb, e - s, n, pb); F(run)(pa, pb, k - e, n, e - s, b + 2 * e * ldb, ldb); } }
}
EX void F(upper)(const R *u, u32 ldu, u32 k, R *b, u32 ldb, u32 n, R *pa, R *pb) {
  for (u32 e = k; e > 0; ) { u32 s = (e - 1) / TB * TB; for (u32 i = e; i-- > s; ) { for (u32 j = i + 1; j < e; j++) F(axpy)(u[2 * (i * ldu + j)], u[2 * (i * ldu + j) + 1], b + 2 * j * ldb, b + 2 * i * ldb, n);
      double dr = u[2 * (i * ldu + i)], di = u[2 * (i * ldu + i) + 1], q = 1 / (dr * dr + di * di); R *y = b + 2 * i * ldb; for (u32 c = 0; c < n; c++) { double r = y[2 * c], t = y[2 * c + 1]; y[2 * c] = (r * dr + t * di) * q; y[2 * c + 1] = (t * dr - r * di) * q; } }
    if (s) { F(packA)(u + 2 * s, ldu, s, e - s, pa); F(packB)(b + 2 * s * ldb, ldb, e - s, n, pb); F(run)(pa, pb, s, n, e - s, b, ldb); } e = s; }
}
#undef MR
#undef TB
