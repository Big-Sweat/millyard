/* DILU-preconditioned BiCGStab for NV systems that share one matrix, in elements of type RT; vectors are interleaved.
   The residual of the present solution is formed in double precision, the correction is solved for in RT and added at the end. */
#define CAT3_(a, b, c) a##b##c
#define CAT3(a, b, c) CAT3_(a, b, c)
#define N_(x) CAT3(x, NV, RN)
#if NV == 1
typedef RT N_(rv);
typedef double N_(dv);
#define SR(x) ((RT)(x))
#define TOD(x) ((double)(x))
#else
typedef RT N_(rv) __attribute__((vector_size(NV * sizeof(RT))));
typedef double N_(dv) __attribute__((vector_size(NV * 8)));
#define SR(x) ((N_(rv)){0} + (RT)(x))
#define TOD(x) __builtin_convertvector(x, N_(dv))
#endif
#define V_ N_(rv)
#define D_ N_(dv)
INL V_ N_(lanes)(const double *p) {
  V_ v;
  RT *e = (RT *)&v;
  for (int m = 0; m < NV; m++) e[m] = (RT)p[m];
  return v;
}
/* y = M^-1 p and the part of A y that stays inside the block */
INL void N_(apply)(const Ilu *I, int b, int t, const V_ *RESTRICT p, V_ *RESTRICT y, V_ *RESTRICT v) {
  const Pat *A = &I->P->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0;
  const int *RESTRICT pl = A->pl + r0, *RESTRICT pu = A->pu + r0;
  const uint16_t *RESTRICT jl = A->jl, *RESTRICT ju = A->ju;
  const RT *RESTRICT vl = I->V, *RESTRICT vu = vl + I->nl, *RESTRICT D = (const RT *)I->D + r0, *RESTRICT E = (const RT *)I->E + r0;
  V_ *RESTRICT w = scratch(t, sizeof(V_) * (size_t)(n + 4));
  for (int i = 0; i < n; i++) {
    V_ s = p[i];
    for (int k = pl[i]; k < pl[i + 1]; k++) s -= SR(vl[k]) * w[jl[k]];
    w[i] = s * SR(E[i]);
  }
  for (int i = n - 1; i >= 0; i--) {
    V_ s = SR(0);
    for (int k = pu[i]; k < pu[i + 1]; k++) s += SR(vu[k]) * y[ju[k]];
    y[i] = w[i] - s * SR(E[i]);
    v[i] = s;
  }
  for (int i = 0; i < n; i++) {
    V_ s = v[i] + SR(D[i]) * y[i];
    for (int k = pl[i]; k < pl[i + 1]; k++) s += SR(vl[k]) * y[jl[k]];
    v[i] = s;
  }
}
/* v += the part of A y that comes from other blocks */
INL void N_(others)(const Ilu *I, int b, const V_ *RESTRICT y, V_ *RESTRICT v) {
  const Pat *A = &I->P->A;
  const RT *RESTRICT vo = (const RT *)I->V + I->nl + I->nu;
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    V_ s = SR(0);
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += SR(vo[k]) * y[A->jo[k]];
    v[A->ro[e]] += s;
  }
}
static void N_(bi)(void *a_, int b, int t) {
  const BiA *a = a_;
  const Ilu *I = a->I;
  const Plan *P = I->P;
  const Pat *A = &P->A;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  const int *RESTRICT ord = P->ord;
  V_ *x = (V_ *)I->W[0], *r = (V_ *)I->W[1], *z = (V_ *)I->W[2], *p = (V_ *)I->W[3], *v = (V_ *)I->W[4], *s = (V_ *)I->W[5], *q = (V_ *)I->W[6], *y = (V_ *)I->W[7];
  D_ *R = (D_ *)I->R;
  const V_ be = N_(lanes)(a->be), al = N_(lanes)(a->al), w = N_(lanes)(a->w), wn = -w;
  D_ d1 = {0}, d2 = {0};
  switch (a->step) {
  case 0: { /* values and factors of the matrix, if they are new, and R = b - A x */
    const double *RESTRICT m_ = a->a, *RESTRICT dg = a->d;
    if (a->load) {
      RT *RESTRICT V = I->V, *RESTRICT D = I->D, *RESTRICT E = I->E;
      double *RESTRICT e = scratch(t, sizeof(double) * (size_t)(r1 - r0 + 4));
      for (int k = A->pl[r0]; k < A->pl[r1]; k++) V[k] = (RT)m_[P->kl[k]];
      V += I->nl;
      for (int k = A->pu[r0]; k < A->pu[r1]; k++) V[k] = (RT)m_[P->ku[k]];
      V += I->nu;
      for (int k = A->po[A->os[b]]; k < A->po[A->os[b + 1]]; k++) V[k] = (RT)m_[P->ko[k]];
      for (int i = r0; i < r1; i++) {
        const double d = dg[ord[i]];
        double f = d;
        for (int k = A->pl[i]; k < A->pl[i + 1]; k++)
          if (P->tl[k] >= 0) f -= m_[P->kl[k]] * m_[P->ku[P->tl[k]]] * e[A->jl[k]];
        e[i - r0] = 1 / f;
        D[i] = (RT)d;
        E[i] = (RT)(1 / f);
      }
    }
    for (int i = r0; i < r1; i++) {
      const int c = ord[i];
      double *g = (double *)(R + i);
      for (int m = 0; m < NV; m++) g[m] = m < a->nv ? a->B[m][c] - dg[c] * a->X[m][c] : 0;
      for (int k = a->ia[c]; k < a->ia[c + 1]; k++) {
        const double A_ = m_[k];
        const int j = a->ja[k];
        for (int m = 0; m < a->nv; m++) g[m] -= A_ * a->X[m][j];
      }
      d1 += R[i] * R[i];
    }
    break;
  }
  case 2: /* p = r + be (p - w v), y = M^-1 p, v = A y */
    if (a->first)
      for (int i = r0; i < r1; i++) {
        const double *g = (const double *)(R + i);
        double e[4];
        for (int m = 0; m < NV; m++) e[m] = g[m] * a->scale[m];
        p[i] = r[i] = z[i] = N_(lanes)(e);
        x[i] = SR(0);
      }
    else
      for (int i = r0; i < r1; i++) p[i] = r[i] + be * (p[i] + wn * v[i]);
    N_(apply)(I, b, t, p + r0, y + r0, v + r0);
    return;
  case 3:
    N_(others)(I, b, y, v);
    for (int i = r0; i < r1; i++) d1 += TOD(z[i]) * TOD(v[i]);
    break;
  case 4: /* x += al y, s = r - al v, y = M^-1 s, q = A y */
    for (int i = r0; i < r1; i++) {
      x[i] += al * y[i];
      s[i] = r[i] - al * v[i];
    }
    N_(apply)(I, b, t, s + r0, y + r0, q + r0);
    return;
  case 5:
    N_(others)(I, b, y, q);
    for (int i = r0; i < r1; i++) {
      const D_ e = TOD(q[i]);
      d1 += e * TOD(s[i]);
      d2 += e * e;
    }
    break;
  case 6: /* x += w y, r = s - w q */
    for (int i = r0; i < r1; i++) {
      x[i] += w * y[i];
      r[i] = s[i] - w * q[i];
      const D_ e = TOD(r[i]);
      d1 += e * e;
      d2 += TOD(z[i]) * e;
    }
    break;
  case 7: /* add the correction, keeping the result within its limits */
    for (int i = r0; i < r1; i++) {
      const RT *g = (const RT *)(x + i);
      const int c = ord[i];
      for (int m = 0; m < a->nv; m++) {
        const double o = a->X[m][c], n = o + g[m] * a->back[m];
        a->X[m][c] = a->clip ? clip1(n, o, a->lo, a->hi, a->least) : n;
      }
    }
    return;
  }
  memcpy(a->s1 + 4 * b, &d1, sizeof d1);
  memcpy(a->s2 + 4 * b, &d2, sizeof d2);
}
#undef V_
#undef D_
#undef SR
#undef TOD
#undef N_
#undef NV
