/* Cell gradients (least squares or Gauss) and the limiter, for up to three fields in one pass.
   Contributions are added in the order of the face numbers, as the JavaScript does, so the results are the same to the last digit. */
#include "core.h"
typedef struct {
  const Plan *P;
  int nq, gg, lim, given; /* lim: 0 none, 1 smooth (Venkatakrishnan), 2 strictly monotone; given: G is there already, only limit it */
  const double *phi[3], *pb[3], *M, *V, *cy;
  double *G[3], e2[3], *lo[3], *hi[3];
  double *S, *O, *X; /* taken from the unlimited gradients on the way: strain rate and vorticity (fields u, v, w), product of the first and the last field */
} GradA;
INL v2d max2(v2d a, v2d b) {
  const __typeof__(a > b) m = a > b;
  return (v2d)((m & (__typeof__(m))a) | (~m & (__typeof__(m))b));
}
INL double limfac(double d, double up, double dn, double e2, const int lim) {
  if (d * d < 1e-60) return 1;
  if (lim == 2) return dmin(1, dmin(up, -dn) / fabs(d));
  const double D = d > 0 ? up : dn;
  return (D * D + e2 + 2 * d * D) / (D * D + 2 * d * d + D * d + e2);
}
INL void grad_block(const GradA *a, int b, int t, const int nq, const int gg, const int lim, const int two) {
  const Plan *P = a->P;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *RESTRICT ord = P->ord + r0, f0 = P->fs[b], f1 = P->fs[b + 1];
  /* per field: sum[n+1] of four, bounds[n+1] as (-min, max), limiter[n+1], value[n+1] */
  const size_t w = (size_t)n + 4;
  double *base = scratch(t, sizeof(double) * w * 8 * (size_t)nq);
  vd *sum[3];
  v2d *mm[3];
  double *lf[3], *ph[3];
  for (int q = 0; q < nq; q++) {
    double *p = base + 8 * w * q;
    sum[q] = (vd *)p;
    mm[q] = (v2d *)(p + 4 * w);
    lf[q] = p + 6 * w;
    ph[q] = p + 7 * w;
    const double *RESTRICT f = a->phi[q];
    memset(p, 0, sizeof(double) * 4 * w);
    if (lim) {
      for (int i = 0; i < n; i++) {
        const double v = ph[q][i] = f[ord[i]];
        mm[q][i] = (v2d){-v, v};
        lf[q][i] = 1;
      }
      ph[q][n] = 0;
      mm[q][n] = (v2d){0, 0};
      lf[q][n] = 1;
    }
  }
  for (int k = f0; k < f1; k += 4) {
    vd x, y, z = sp(0), r2 = sp(1), fw = sp(0), g1 = sp(0);
    if (gg) {
      x = ld(P->pSx + k);
      y = ld(P->pSy + k);
      if (!two) z = ld(P->Sz + k);
      fw = ld(P->fw + k);
      g1 = 1 - fw;
    } else {
      x = ld(P->rPx + k) - ld(P->rNx + k);
      y = ld(P->rPy + k) - ld(P->rNy + k);
      r2 = x * x + y * y;
      if (!two) {
        z = ld(P->rPz + k) - ld(P->rNz + k);
        r2 = r2 + z * z;
      }
    }
    const uint16_t *lP = P->lP + k, *lN = P->lN + k;
    for (int q = 0; q < nq; q++) {
      const vd A = ga(a->phi[q], P->fP + k), B = ga(a->phi[q], P->fN + k);
      const vd v = gg ? fw * A + g1 * B : (B - A) / r2;
      vd g[4] = {v * x, v * y, two ? sp(0) : v * z, sp(0)};
      tr4(g, g + 1, g + 2, g + 3);
      vd *RESTRICT s = sum[q];
      for (int i = 0; i < 4; i++) {
        s[lP[i]] += g[i];
        if (gg) s[lN[i]] -= g[i];
        else s[lN[i]] += g[i];
      }
      if (lim) {
        v2d *RESTRICT m = mm[q];
        for (int i = 0; i < 4; i++) {
          m[lP[i]] = max2(m[lP[i]], (v2d){-B[i], B[i]});
          m[lN[i]] = max2(m[lN[i]], (v2d){-A[i], A[i]});
        }
      }
    }
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int i = P->hl[h], f = P->hf[h] - P->o.nInt;
    for (int q = 0; q < nq; q++) {
      const double v = a->pb[q][f];
      vd s;
      if (gg) s = sp(v) * (vd){g[BG_PX], g[BG_PY], g[BG_SZ], 0};
      else {
        const double x = g[BG_RX], y = g[BG_RY], z = g[BG_RZ];
        s = sp((v - a->phi[q][ord[i]]) / (x * x + y * y + z * z)) * (vd){x, y, z, 0};
      }
      sum[q][i] += s;
      if (lim) mm[q][i] = max2(mm[q][i], (v2d){-v, v});
    }
  }
  for (int q = 0; q < nq; q++) {
    double *RESTRICT G = a->G[q];
    if (a->given)
      for (int i = 0; i < n; i++) sum[q][i] = (vd){G[3 * ord[i]], G[3 * ord[i] + 1], G[3 * ord[i] + 2], 0};
    else if (gg)
      for (int i = 0; i < n; i++) sum[q][i] /= sp(a->V[ord[i]]);
    else
      for (int i = 0; i < n; i++) {
        const double *m = a->M + 6 * (size_t)ord[i];
        const double A = sum[q][i][0], B = sum[q][i][1], D = sum[q][i][2];
        sum[q][i] = (vd){m[0] * A + m[1] * B + m[2] * D, m[1] * A + m[3] * B + m[4] * D, m[2] * A + m[4] * B + m[5] * D, 0};
      }
  }
  if (a->S)
    for (int i = 0; i < n; i++) {
      const vd g = sum[0][i], h = sum[nq > 1 ? 1 : 0][i], z = nq > 2 ? sum[2][i] : sp(0);
      const double p = g[1] + h[0], q = g[2] + z[0], r = h[2] + z[1];
      double s = 2 * (g[0] * g[0] + h[1] * h[1] + z[2] * z[2]) + p * p + q * q + r * r;
      if (P->axi) {
        const double e = a->phi[1][ord[i]] / a->cy[ord[i]];
        s += 2 * (e * e);
      }
      a->S[ord[i]] = sqrt(s);
    }
  if (a->O)
    for (int i = 0; i < n; i++) {
      const vd g = sum[0][i], h = sum[nq > 1 ? 1 : 0][i], z = nq > 2 ? sum[2][i] : sp(0);
      const double p = h[0] - g[1], q = z[0] - g[2], r = z[1] - h[2];
      a->O[ord[i]] = sqrt(p * p + q * q + r * r);
    }
  if (a->X)
    for (int i = 0; i < n; i++) {
      const vd g = sum[0][i], h = sum[nq - 1][i];
      a->X[ord[i]] = g[0] * h[0] + g[1] * h[1] + g[2] * h[2];
    }
  if (lim) {
    for (int k = f0; k < f1; k += 4)
      for (int side = 0; side < 2; side++) {
        const uint16_t *l = side ? P->lN + k : P->lP + k;
        const vd x = ld((side ? P->rNx : P->rPx) + k), y = ld((side ? P->rNy : P->rPy) + k), z = two ? sp(0) : ld((side ? P->rNz : P->rPz) + k);
        for (int q = 0; q < nq; q++) {
          vd g[4] = {sum[q][l[0]], sum[q][l[1]], sum[q][l[2]], sum[q][l[3]]};
          tr4(g, g + 1, g + 2, g + 3);
          vd d = g[0] * x + g[1] * y;
          if (!two) d = d + g[2] * z;
          const vd f = gal(ph[q], l);
          const vd lo = {-mm[q][l[0]][0], -mm[q][l[1]][0], -mm[q][l[2]][0], -mm[q][l[3]][0]};
          const vd hi = {mm[q][l[0]][1], mm[q][l[1]][1], mm[q][l[2]][1], mm[q][l[3]][1]};
          vd v;
          if (lim == 2) v = vmin(sp(1), vmin(hi - f, f - lo) / vabs(d));
          else {
            const vd D = sel(d > 0, hi - f, lo - f), e2 = sp(a->e2[q]);
            v = (D * D + e2 + 2 * d * D) / (D * D + 2 * d * d + D * d + e2);
          }
          v = sel(d * d < 1e-60, sp(1), v);
          double *RESTRICT L = lf[q];
          for (int i = 0; i < 4; i++)
            if (v[i] < L[l[i]]) L[l[i]] = v[i];
        }
      }
    for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
      const double *g = P->bgeo + (size_t)BG_N * h;
      const int i = P->hl[h];
      for (int q = 0; q < nq; q++) {
        const vd s = sum[q][i];
        const double f = ph[q][i];
        const double v = limfac(s[0] * g[BG_RX] + s[1] * g[BG_RY] + s[2] * g[BG_RZ], mm[q][i][1] - f, -mm[q][i][0] - f, a->e2[q], lim);
        if (v < lf[q][i]) lf[q][i] = v;
      }
    }
  }
  for (int q = 0; q < nq; q++) {
    double *RESTRICT G = a->G[q];
    for (int i = 0; i < n; i++) {
      const vd s = lim ? sum[q][i] * sp(lf[q][i]) : sum[q][i];
      double *g = G + 3 * (size_t)ord[i];
      g[0] = s[0];
      g[1] = s[1];
      g[2] = s[2];
    }
  }
}
#define ONE(nq, gg, lim, two) grad_block(a, b, t, nq, gg, lim, two)
#define LIMS(nq, gg, two)                                                                                                                            \
  do {                                                                                                                                               \
    if (!a->lim) ONE(nq, gg, 0, two);                                                                                                                \
    else if (a->lim == 1) ONE(nq, gg, 1, two);                                                                                                       \
    else ONE(nq, gg, 2, two);                                                                                                                        \
  } while (0)
static void grad_lsq2(void *a_, int b, int t) {
  const GradA *a = a_;
  if (a->nq == 1) LIMS(1, 0, 1);
  else LIMS(2, 0, 1);
}
static void grad_lsq3(void *a_, int b, int t) {
  const GradA *a = a_;
  if (a->nq == 1) LIMS(1, 0, 0);
  else if (a->nq == 2) LIMS(2, 0, 0);
  else LIMS(3, 0, 0);
}
static void grad_gg(void *a_, int b, int t) {
  const GradA *a = a_;
  if (a->nq == 1) LIMS(1, 1, 0);
  else if (a->nq == 2) LIMS(2, 1, 0);
  else LIMS(3, 1, 0);
}
#undef ONE
#undef LIMS
static void range_task(void *a_, int b, int t) {
  (void)t;
  GradA *a = a_;
  const int n = a->P->n, nB = a->P->nB, i0 = LO(n, b, nB), i1 = LO(n, b + 1, nB);
  for (int q = 0; q < a->nq; q++) {
    const double *RESTRICT f = a->phi[q];
    vd l = sp(1e300), h = sp(-1e300);
    int i = i0;
    for (; i + 4 <= i1; i += 4) {
      const vd v = ld(f + i);
      l = vmin(v, l);
      h = vmax(v, h);
    }
    double lo = 1e300, hi = -1e300;
    for (int k = 0; k < 4; k++) {
      lo = dmin(lo, l[k]);
      hi = dmax(hi, h[k]);
    }
    for (; i < i1; i++) {
      lo = dmin(f[i], lo);
      hi = dmax(f[i], hi);
    }
    a->lo[q][b] = lo;
    a->hi[q][b] = hi;
  }
}
/* grad(plan, M?, V?, then phi, phib, G for one to three fields, S?, O?, X?, cy?, q: [fields, gauss, limiter 0 to 2, limTol, only limit]) */
static void k_grad(Call *c) {
  Plan *P = (Plan *)c->h;
  GradA a = {.P = P, .nq = (int)c->q[0], .gg = c->q[1] != 0, .lim = (int)c->q[2], .given = c->q[4] != 0, .M = c->p[0], .V = c->p[1],
             .S = c->p[11], .O = c->p[12], .X = c->p[13], .cy = c->p[14]};
  if (!P->geo || a.nq < 1 || a.nq > 3 || (a.gg ? !a.V : !a.M) || ((a.S || a.O) && a.nq < 2) || (a.S && P->axi && !a.cy)) {
    c->err = "gradient: not ready";
    return;
  }
  for (int q = 0; q < a.nq; q++) {
    a.phi[q] = c->p[2 + 3 * q];
    a.pb[q] = c->p[3 + 3 * q];
    a.G[q] = c->p[4 + 3 * q];
    if (!a.phi[q] || !a.G[q]) {
      c->err = "gradient: missing field";
      return;
    }
  }
  if (a.lim == 1) {
    double *w = plan_work(P, 6 * (size_t)P->nB);
    for (int q = 0; q < a.nq; q++) {
      a.lo[q] = w + 2 * q * P->nB;
      a.hi[q] = a.lo[q] + P->nB;
    }
    par(P->nB, range_task, &a);
    for (int q = 0; q < a.nq; q++) {
      double lo = 1e300, hi = -1e300;
      for (int b = 0; b < P->nB; b++) {
        lo = dmin(lo, a.lo[q][b]);
        hi = dmax(hi, a.hi[q][b]);
      }
      const double e = c->q[3] * (hi - lo);
      a.e2[q] = e * e + 1e-60;
    }
  }
  par(P->nB, a.gg ? grad_gg : P->two && a.nq < 3 ? grad_lsq2 : grad_lsq3, &a);
}
