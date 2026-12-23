/* Turbulence sources and eddy viscosity: the loops of turbulence(), omFace() and eddy() in solver.js */
#include "vmath.h"
#define KAPPA 0.4187
#define CMU 0.09
#define CMU14 0.54772255750516611 /* CMU^(1/4) */
#define CMU34 0.16431676725154984 /* CMU^(3/4) */
/* The SST model's own near-wall solution (SSTW in solver.js), as logarithms at y+ = 0.2 * 1.25^j: speed, omega, production of k, one after the other.
   native.js reads the numbers off solver.js, so there is only one copy of them. */
#define SST_N 44
#define SST_L0 (-1.6094379124341003) /* log 0.2 */
#define SST_H 0.22314355131420976    /* log 1.25 */
INL double sst_at(const double *A, double y, double lo, double hi) {
  const double x = (slog(y) - SST_L0) / SST_H;
  if (x <= 0) return sexp(A[0] + lo * x * SST_H);
  if (x >= SST_N - 1) return sexp(A[SST_N - 1] + hi * (x - SST_N + 1) * SST_H);
  const int j = (int)x;
  return sexp(A[j] + (x - j) * (A[j + 1] - A[j]));
}
INL double sst_u(const double *A, double y) { return y < 0.2 ? y : sst_at(A, y, 1, 0.1); }
/* y+ from the cell Reynolds number U y / nu = y+ U+ */
INL double sst_y(const double *A, double R) {
#define LR(j) (A[j] + SST_L0 + (j) * SST_H)
  const double x = slog(R);
  int a = 0, b = SST_N - 1;
  if (x <= LR(0)) return sqrt(R);
  if (x >= LR(b)) return sexp(SST_L0 + b * SST_H + (x - LR(b)) / 1.1);
  while (b - a > 1) {
    const int m = (a + b) >> 1;
    if (LR(m) <= x) a = m;
    else b = m;
  }
  return sexp(SST_L0 + (a + (x - LR(a)) / (LR(b) - LR(a))) * SST_H);
#undef LR
}

/* ================= walls: production of k and the value of epsilon or omega in the cells beside them ================= */
#define TW_A(X)                                                                                                                                      \
  X(CD, rho, "dN") X(CD, mu, "dN") X(CD, mut, "dN") X(CD, k, "dN") X(CD, e, "dN") X(CD, S, "dN") X(MD, pin, "dN") X(MD, Gk, "dN") X(MD, cn, "dN")   \
  X(CD, utau, "dB") X(CD, y0, "dB?") X(CB, kind, "bB") X(CB, slip, "bB") X(CD, ys, "dB?") X(CD, sstT, "d*?")
#define TW_Q(X) X(sst)
typedef struct {
  TW_Q(KQ_FIELD)
} TwQ;
typedef struct {
  Plan *P;
  TwQ q;
  TW_A(KA_FIELD)
} TwA;
static void tw_task(void *a_, int b, int t) {
  (void)t;
  const TwA *a = a_;
  const Plan *P = a->P;
  const int sst = a->q.sst != 0, *ord = P->ord + P->A.bs[b];
  for (int i = P->A.bs[b]; i < P->A.bs[b + 1]; i++) {
    const int c = P->ord[i];
    a->pin[c] = a->cn[c] = 0;
    a->Gk[c] = -1;
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const int i = P->hf[h] - P->o.nInt, c = ord[P->hl[h]];
    if (a->kind[i] != WALL || a->slip[i]) continue;
    const double *g = P->bgeo + (size_t)BG_N * h;
    const double y = g[BG_SM] / g[BG_GD] + (a->y0 ? a->y0[i] : 0), r = a->rho[c], nu = a->mu[c] / r, k = a->k[c], us = CMU14 * sqrt(k), ut = a->utau[i];
    if (a->Gk[c] < 0) a->Gk[c] = 0;
    if (a->sstT) { /* first cell of a smooth wall: from the table */
      const double ys = a->ys[i], uv = ys * nu / y, u2 = ut * ut;
      a->pin[c] += sst_at(a->sstT + SST_N, ys, -2, -1) * uv * uv / nu;
      a->Gk[c] += r * sst_at(a->sstT + 2 * SST_N, ys, 4, -1) * (u2 * u2) / nu;
    } else if (sst) {
      const double wv = 6 * nu / (0.075 * y * y), wl = sqrt(k) / (CMU14 * KAPPA * y);
      a->pin[c] += sqrt(wv * wv + wl * wl);
      if (y * us / nu > 11.225) {
        const double tw = r * (ut * ut);
        a->Gk[c] += tw * tw / (KAPPA * r * us * y);
      } else a->Gk[c] += dmin(a->mut[c] * (a->S[c] * a->S[c]), 10 * CMU * r * k * a->e[c]);
    } else {
      const double tw = r * (ut * ut);
      a->Gk[c] += tw * tw / (KAPPA * r * dmax(us, 11.225 * nu / y) * y);
      a->pin[c] += CMU34 * (k * sqrt(k)) / (KAPPA * y);
    }
    a->cn[c]++;
  }
  /* mean over the walls of a cell; done once per cell, at its first wall face */
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const int c = ord[P->hl[h]];
    if (a->cn[c] > 0) {
      a->pin[c] = dmax(a->pin[c] / a->cn[c], 1e-20);
      a->Gk[c] /= a->cn[c];
      a->cn[c] = -a->cn[c];
    }
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const int c = ord[P->hl[h]];
    if (a->cn[c] < 0) a->cn[c] = -a->cn[c];
  }
}
static void k_turbWall(Call *c) {
  TwA a = {.P = (Plan *)c->h, .q = NUMBERS(TwQ, c)};
  int i_ = 0;
  TW_A(KA_LOAD)
  if (!a.P->geo || (a.sstT && (!a.ys || c->len[14] < 3 * SST_N))) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, tw_task, &a);
}

/* ================= sources and diffusivities, cell by cell ================= */
#define TS_A(X)                                                                                                                                      \
  X(CD, rho, "dN") X(CD, mu, "dN") X(CD, mut, "dN") X(CD, k, "dN") X(CD, e, "dN") X(CD, nt, "dN") X(CD, wd, "dN") X(CD, S, "dN") X(CD, Gk, "dN?")   \
  X(MD, F1, "dN?") X(MD, CDkw, "dN?") X(MD, gam, "dN") X(MD, Su, "dN") X(MD, Sp, "dN")
#define TS_Q(X) X(what) X(se) X(sk)
/* what: 0 omega of SST (CDkw holds grad k . grad omega on entry), 1 k of SST, 2 epsilon, 3 epsilon of RNG, 4 k of the k-epsilon models,
   5 Spalart-Allmaras (S holds the vorticity and CDkw the squared gradient of nt) */
typedef struct {
  TS_Q(KQ_FIELD)
} TsQ;
typedef struct {
  Plan *P;
  TsQ q;
  TS_A(KA_FIELD)
} TsA;
/* growth minus decay of nt, per unit mass (Spalart-Allmaras) */
INL vd sa_net(vd n, vd nu, vd O, vd d) {
  const double cb1 = 0.1355, cb2 = 0.622, sg = 2.0 / 3, kp = 0.41, cw1 = cb1 / (kp * kp) + (1 + cb2) / sg;
  const vd X = n / nu, X3 = X * X * X, f1 = X3 / (X3 + 357.911), f2 = 1 - X / (1 + X * f1), kw = kp * d, kd = kw * kw;
  const vd s = vmax(vmax(O + n / kd * f2, 0.3 * O), sp(1e-12)), R = vmin(n / (s * kd), sp(10)), R2 = R * R;
  const vd g = R + 0.3 * (R2 * R2 * R2 - R), g2 = g * g, fw = g * vpow(65 / (g2 * g2 * g2 + 64), sp(1.0 / 6)), nd = n / d;
  return cb1 * s * n - cw1 * fw * (nd * nd);
}
INL void ts_four(const TsA *a, const int what, const double *const *p, double *const *o) {
  /* p: rho mu mut k e nt wd S Gk F1 CD; o: F1 CD gam Su Sp */
  const vd rho = ld(p[0]), mu = ld(p[1]), mut = ld(p[2]), k = ld(p[3]), e = ld(p[4]), wd = ld(p[6]), S = ld(p[7]), zero = sp(0);
  vd gam = zero, Su = zero, Sp = zero;
  if (what == 0) {
    const vd cd = 2 * 0.856 / e * ld(p[10]), y = wd, nu = mu / rho;
    const vd a1 = vmin(vmax(vsqrt(k) / (0.09 * e * y), 500 * nu / (y * y * e)), 4 * 0.856 * k / (vmax(cd, sp(1e-10)) * y * y)), a2 = a1 * a1;
    const vd f = vtanh(a2 * a2), ga_ = f * 5 / 9 + (1 - f) * 0.44, be = f * 0.075 + (1 - f) * 0.0828;
    const vd Pk = vmin(mut * (S * S), 10 * CMU * rho * k * e), cr = (1 - f) * rho * cd;
    gam = mu + mut * (f * 0.5 + (1 - f) * 0.856);
    Su = ga_ * rho / vmax(mut, 1e-12 * mu) * Pk + vmax(cr, zero);
    Su = vmin(Su, ga_ * rho * (S * S) + vmax(cr, zero));
    Sp = be * rho * e + vmax(-cr, zero) / e;
    st(o[0], f);
    st(o[1], cd);
  } else if (what == 1) {
    const vd f = ld(p[9]), Gk = ld(p[8]);
    gam = mu + mut * (f * 0.85 + 1 - f);
    Su = sel(Gk >= 0, Gk, vmin(mut * (S * S), 10 * CMU * rho * k * e));
    Sp = CMU * rho * e;
  } else if (what == 2 || what == 3) {
    const vd Gk = ld(p[8]), Pk = sel(Gk >= 0, Gk, mut * (S * S));
    const double C1 = what == 3 ? 1.42 : 1.44;
    vd c2 = sp(what == 3 ? 1.68 : 1.92);
    if (what == 3) {
      const vd et = vmin(S * k / e, sp(50)), e3 = et * et * et;
      c2 += 0.0845 * e3 * (1 - et / 4.38) / (1 + 0.012 * e3);
    }
    gam = mu + mut / a->q.se;
    Su = C1 * Pk * e / k + vmax(zero, -c2) * rho * (e * e) / k;
    Sp = vmax(zero, c2) * rho * e / k;
  } else if (what == 4) {
    const vd Gk = ld(p[8]);
    gam = mu + mut / a->q.sk;
    Su = sel(Gk >= 0, Gk, mut * (S * S));
    Sp = rho * e / k;
  } else {
    const double cb2 = 0.622, sg = 2.0 / 3;
    const vd nu = mu / rho, n = vmax(ld(p[5]), 1e-6 * nu), F = sa_net(n, nu, S, wd);
    /* the decay term bends sharply: follow its slope (Newton), or the buffer layer flips between two states */
    const vd J = vmax(vmax((F - sa_net(1.001 * n, nu, S, wd)) / (0.001 * n), -F / n), zero);
    gam = (mu + rho * n) / sg;
    Su = rho * (F + J * n + cb2 / sg * ld(p[10]));
    Sp = rho * J;
  }
  st(o[2], gam);
  st(o[3], Su);
  st(o[4], Sp);
}
INL void ts_range(const TsA *a, int b, const int what) {
  RANGE(a->P, b, i0, i1);
  const double *in[11] = {a->rho, a->mu, a->mut, a->k, a->e, a->nt, a->wd, a->S, a->Gk, a->F1, a->CDkw};
  double *out[5] = {a->F1, a->CDkw, a->gam, a->Su, a->Sp}, pad[11][4], res[5][4];
  for (int i = i0; i < i1; i += 4) {
    const int m = imin(4, i1 - i);
    const double *p[11];
    double *o[5];
    for (int q = 0; q < 11; q++) {
      p[q] = in[q] ? in[q] + i : pad[q];
      if (m < 4 && in[q]) { /* the last few cells: repeat the last one to fill the vector */
        for (int j = 0; j < 4; j++) pad[q][j] = in[q][i + imin(j, m - 1)];
        p[q] = pad[q];
      }
    }
    for (int q = 0; q < 5; q++) o[q] = m == 4 && out[q] ? out[q] + i : res[q];
    ts_four(a, what, p, o);
    if (m < 4)
      for (int q = what == 0 ? 0 : 2; q < 5; q++)
        for (int j = 0; j < m; j++) out[q][i + j] = res[q][j];
  }
}
static void ts_task(void *a_, int b, int t) {
  (void)t;
  const TsA *a = a_;
  switch ((int)a->q.what) {
  case 0: ts_range(a, b, 0); break;
  case 1: ts_range(a, b, 1); break;
  case 2: ts_range(a, b, 2); break;
  case 3: ts_range(a, b, 3); break;
  case 4: ts_range(a, b, 4); break;
  default: ts_range(a, b, 5);
  }
}
static void k_turbSrc(Call *c) {
  TsA a = {.P = (Plan *)c->h, .q = NUMBERS(TsQ, c)};
  int i_ = 0;
  TS_A(KA_LOAD)
  const int w = (int)a.q.what;
  if (w < 0 || w > 5 || ((w == 5 || w == 0) && !a.CDkw) || (w < 2 && !a.F1) || (w > 0 && w < 5 && !a.Gk)) {
    c->err = "missing field";
    return;
  }
  par(a.P->nB, ts_task, &a);
}
/* boundary diffusivity: molecular viscosity (times a factor) at walls, that of the cell elsewhere */
#define TB_A(X) X(CD, mu, "dN") X(CD, gam, "dN") X(MD, tgb, "dB") X(CB, kind, "bB")
#define TB_Q(X) X(factor)
typedef struct {
  TB_Q(KQ_FIELD)
} TbQ;
typedef struct {
  Plan *P;
  TbQ q;
  TB_A(KA_FIELD)
} TbA;
static void tb_task(void *a_, int b, int t) {
  (void)t;
  const TbA *a = a_;
  const Plan *P = a->P;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const int i = P->hf[h] - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]];
    a->tgb[i] = a->kind[i] == WALL ? a->mu[c] * a->q.factor : a->gam[c];
  }
}
static void k_turbBnd(Call *c) {
  TbA a = {.P = (Plan *)c->h, .q = NUMBERS(TbQ, c)};
  int i_ = 0;
  TB_A(KA_LOAD)
  par(a.P->nB, tb_task, &a);
}

/* ================= omega beside walls: face diffusivity and sink that follow the true power law ================= */
#define OM_A(X)                                                                                                                                      \
  X(CD, gam, "dN") X(CD, wd, "dN") X(CD, e, "dN") X(CD, mu, "dN") X(CD, rho, "dN") X(CD, wth, "dN") X(CD, F1, "dN") X(MD, omf, "dI") X(MD, omr, "dN") \
  X(MD, omx, "dN") X(MD, Sp, "dN?")
typedef struct {
  Plan *P;
  OM_A(KA_FIELD)
} OmA;
static void om_task(void *a_, int b, int t) {
  const OmA *a = a_;
  const Plan *P = a->P;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *ord = P->ord + r0, two = P->two;
  double *X = scratch(t, sizeof(double) * (size_t)(n + 1));
  for (int i = 0; i <= n; i++) X[i] = 1;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    const vd x = ld(P->fw + k), wP = ga(a->wd, iP), wN = ga(a->wd, iN), one = sp(1);
    vd g = x * ga(a->gam, iP) + (1 - x) * ga(a->gam, iN);
    const vl first = wP < wN;
    const vd d1 = sel(first, wP, wN), d2 = sel(first, wN, wP), eP = ga(a->e, iP), eN = ga(a->e, iN), e1 = sel(first, eP, eN), e2 = sel(first, eN, eP);
    const vd dx = ld(P->rPx + k) - ld(P->rNx + k), dy = ld(P->rPy + k) - ld(P->rNy + k), dz = two ? sp(0) : ld(P->rPz + k) - ld(P->rNz + k);
    const vd L = vsqrt(dx * dx + dy * dy + dz * dz);
    const vl on = (vl)(d2 > 1.01 * d1) & (vl)(e1 > e2) & ~(vl)(d2 - d1 < 0.5 * L);
    if (on[0] | on[1] | on[2] | on[3]) {
      const vd df = x * wP + (1 - x) * wN, m = vmin(vlog(e1 / e2) / vlog(d2 / d1), sp(2.2)), ex = m * e1 * vpow(d1 / df, m) / df;
      const vd kk = vmin(vmax(ex * (d2 - d1) / (e1 - e2), sp(0.3)), sp(1.5)), al = vmin((d2 - d1) / L, one);
      g = sel(on, g * (1 + al * al * (kk - 1)), g);
      for (int i = 0; i < 4; i++)
        if (on[i]) {
          const int far = first[i] ? P->lN[k + i] : P->lP[k + i];
          if (m[i] < X[far] || X[far] == 1) X[far] = m[i];
        }
    }
    for (int i = 0; i < 4; i++)
      if (P->own[k + i]) a->omf[f[i]] = g[i];
  }
  for (int i = 0; i < n; i++) {
    const int c = ord[i];
    const double d = a->wd[c], h = 0.5 * dmin(a->wth[c], 1.8 * d), W = dmin(6 * a->mu[c] / (0.075 * a->rho[c] * d * d * a->e[c]), 1), q = 2 * X[i];
    double r = 1;
    if (!(W < 0.01 || h < 0.02 * d || q < 1.2)) {
      const vd p = vpow((vd){d - h, d + h, d, 1}, (vd){1 - q, 1 - q, q, 1});
      r = 1 + W * ((p[0] - p[1]) / (q - 1) / (2 * h) * p[2] - 1);
    }
    a->omx[c] = X[i];
    a->omr[c] = r;
    if (a->Sp && r != 1) a->Sp[c] += (r - 1) * (a->F1[c] * 0.075 + (1 - a->F1[c]) * 0.0828) * a->rho[c] * a->e[c];
  }
}
/* Sp given: the sink of omega is corrected as well */
static void k_omega(Call *c) {
  OmA a = {.P = (Plan *)c->h};
  int i_ = 0;
  OM_A(KA_LOAD)
  if (!a.P->geo) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, om_task, &a);
}

/* ================= eddy viscosity ================= */
#define ED_A(X) X(CD, rho, "dN") X(CD, mu, "dN") X(MD, mut, "dN") X(CD, k, "dN") X(CD, e, "dN") X(CD, nt, "dN") X(CD, wd, "dN") X(CD, S, "dN?")
#define ED_Q(X) X(what) X(al) X(cap) X(cmu)
typedef struct {
  ED_Q(KQ_FIELD)
} EdQ;
typedef struct {
  Plan *P;
  EdQ q;
  ED_A(KA_FIELD)
} EdA;
INL vd eddy4(const EdA *a, vd rho, vd mu, vd mut, vd k, vd e, vd nt, vd wd, vd S, const int what) {
  vd v;
  if (what == 0) { /* Spalart-Allmaras */
    const vd X = vmax(nt, sp(0)) * rho / mu, X3 = X * X * X;
    v = mu * (X3 * X) / (X3 + 357.911);
  } else if (what == 1) { /* SST */
    const vd nu = mu / rho, a2 = vmax(2 * vsqrt(k) / (0.09 * e * wd), 500 * nu / (wd * wd * e)), F2 = vtanh(a2 * a2);
    v = rho * 0.31 * k / vmax(0.31 * e, S * F2);
  } else v = rho * a->q.cmu * (k * k) / e;
  v = vmin(v, a->q.cap * mu);
  return mut + a->q.al * (v - mut);
}
INL void eddy_range(const EdA *a, int b, const int what) {
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i += 4) {
    const int m = imin(4, i1 - i);
    if (m == 4)
      st(a->mut + i, eddy4(a, ld(a->rho + i), ld(a->mu + i), ld(a->mut + i), ld(a->k + i), ld(a->e + i), ld(a->nt + i), ld(a->wd + i),
                           a->S ? ld(a->S + i) : sp(0), what));
    else
      for (int j = i; j < i1; j++)
        a->mut[j] = eddy4(a, sp(a->rho[j]), sp(a->mu[j]), sp(a->mut[j]), sp(a->k[j]), sp(a->e[j]), sp(a->nt[j]), sp(a->wd[j]), sp(a->S ? a->S[j] : 0), what)[0];
  }
}
static void ed_task(void *a_, int b, int t) {
  (void)t;
  const EdA *a = a_;
  if (a->q.what == 0) eddy_range(a, b, 0);
  else if (a->q.what == 1) eddy_range(a, b, 1);
  else eddy_range(a, b, 2);
}
static void k_eddy(Call *c) {
  EdA a = {.P = (Plan *)c->h, .q = NUMBERS(EdQ, c)};
  int i_ = 0;
  ED_A(KA_LOAD)
  par(a.P->nB, ed_task, &a);
}
