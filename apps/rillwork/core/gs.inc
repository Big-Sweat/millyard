/* Gauss-Seidel for NV systems inside the block, with the values of other blocks held: sweeps forward or (bit set in the pattern) backward */
#define N_(x) CAT(x, NV)
#if NV == 1
#define V_ double
#define SP(x) (x)
#elif NV == 2
#define V_ v2d
#define SP(x) ((v2d){x, x})
#else
#define V_ vd
#define SP(x) ((vd){x, x, x, x})
#endif
static void N_(gs)(void *a_, int b, int t) {
  const GsA *a = a_;
  const Plan *P = a->P;
  const Pat *A = &P->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0;
  const V_ *X = (const V_ *)a->W;
  V_ *RESTRICT x = scratch(t, sizeof(V_) * (size_t)(2 * n + 4)), *RESTRICT f = x + n;
  const double *RESTRICT v = a->a;
  for (int i = 0; i < n; i++) {
    x[i] = X[r0 + i];
    double *g = (double *)(f + i);
    for (int m = 0; m < NV; m++) g[m] = m < a->nv ? a->B[m][P->ord[r0 + i]] : 0;
  }
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    V_ s = SP(0);
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += SP(v[P->ko[k]]) * X[A->jo[k]];
    f[A->ro[e] - r0] -= s;
  }
  for (int it = 0; it < a->sweeps; it++) {
    const int back = (a->way >> it) & 1;
    for (int q = 0; q < n; q++) {
      const int i = back ? n - 1 - q : q;
      V_ s = f[i];
      for (int k = A->pl[r0 + i]; k < A->pl[r0 + i + 1]; k++) s -= SP(v[P->kl[k]]) * x[A->jl[k]];
      for (int k = A->pu[r0 + i]; k < A->pu[r0 + i + 1]; k++) s -= SP(v[P->ku[k]]) * x[A->ju[k]];
      x[i] = s / SP(a->d[P->ord[r0 + i]]);
    }
  }
  for (int i = 0; i < n; i++) {
    const double *g = (const double *)(x + i), *o = (const double *)(X + r0 + i);
    for (int m = 0; m < a->nv; m++) a->X[m][P->ord[r0 + i]] = a->clip ? clip1(g[m], o[m], a->lo, a->hi, a->least) : g[m];
  }
}
static void N_(gsin)(void *a_, int b, int t) {
  (void)t;
  const GsA *a = a_;
  const Plan *P = a->P;
  V_ *X = (V_ *)a->W;
  for (int i = P->A.bs[b]; i < P->A.bs[b + 1]; i++) {
    double *g = (double *)(X + i);
    for (int m = 0; m < NV; m++) g[m] = m < a->nv ? a->X[m][P->ord[i]] : 0;
  }
}
#undef N_
#undef V_
#undef SP
#undef NV
