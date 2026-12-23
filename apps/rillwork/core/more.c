/* The smaller loops of solver.js: temperature sources, properties, strain and vorticity, LES viscosity, tracer, second PISO corrector */
#include "vmath.h"

/* ================= temperature equation: sources before the add-ons' own ================= */
#define EN_A(X)                                                                                                                                      \
  X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, Gu, "d3?") X(CD, Gv, "d3?") X(CD, Gw, "d3?") X(CD, md, "dF") X(CD, mu, "dN") X(CD, mut, "dN")   \
  X(CD, muf, "dI?") X(CD, V, "dN") X(CD, cy, "dN") X(CD, p, "dN") X(CI, cz, "iN") X(CD, qz, "d*?") X(CB, kind, "bB") X(CB, fix, "bB")                \
  X(CD, q, "dB") X(CD, mw, "dB") X(CD, ub, "dB") X(CD, vb, "dB") X(CD, wb, "dB") X(CD, o1rho, "dN?") X(CD, o1u, "dN?") X(CD, o1v, "dN?")             \
  X(CD, o1w, "dN?") X(CD, o1p, "dN?") X(CD, o2rho, "dN?") X(CD, o2u, "dN?") X(CD, o2v, "dN?") X(CD, o2w, "dN?") X(CD, o2p, "dN?") X(MD, gam, "dN")   \
  X(MD, Su, "dN") X(MD, Sp, "dN")
#define EN_Q(X) X(cp) X(k0) X(Prt) X(comp) X(inv) X(heating) X(ho) X(t0) X(t1) X(t2)
typedef struct {
  EN_Q(KQ_FIELD)
} EnQ;
typedef struct {
  Plan *P;
  EnQ n;
  EN_A(KA_FIELD)
} EnA;
INL double strain_of(const double *gu, const double *gv, const double *gw, double hoop) {
  const double p = gu[1] + gv[0], q = gu[2] + (gw ? gw[0] : 0), r = gv[2] + (gw ? gw[1] : 0), z = gw ? gw[2] : 0;
  return sqrt(2 * (gu[0] * gu[0] + gv[1] * gv[1] + z * z) + p * p + q * q + r * r + 2 * (hoop * hoop));
}
static void en_task(void *a_, int b, int t) {
  const EnA *a = a_;
  const Plan *P = a->P;
  const EnQ *n = &a->n;
  const int r0 = P->A.bs[b], m = P->A.bs[b + 1] - r0, *ord = P->ord + r0, comp = n->comp != 0, visc = n->inv == 0, ho = n->ho != 0;
  double *B = scratch(t, sizeof(double) * (size_t)(m + 1));
  memset(B, 0, sizeof(double) * (size_t)(m + 1));
  if (comp)
    for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) { /* kinetic energy carried by the flow, work of viscous stress */
      const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
      const vd F = ga(a->md, f), uP = ga(a->u, iP), uN = ga(a->u, iN), vP = ga(a->v, iP), vN = ga(a->v, iN), wP = ga(a->w, iP), wN = ga(a->w, iN);
      const vl fwd = F >= 0;
      vd x = sel(fwd, uP, uN), y = sel(fwd, vP, vN), z = sel(fwd, wP, wN);
      if (ho) {
        int up[4];
        for (int i = 0; i < 4; i++) up[i] = fwd[i] ? iP[i] : iN[i];
        const vd X = sel(fwd, ld(P->rPx + k), ld(P->rNx + k)), Y = sel(fwd, ld(P->rPy + k), ld(P->rNy + k)), Z = sel(fwd, ld(P->rPz + k), ld(P->rNz + k));
        vd g0, g1, g2;
        ga3(a->Gu, up, &g0, &g1, &g2);
        x += g0 * X + g1 * Y + g2 * Z;
        ga3(a->Gv, up, &g0, &g1, &g2);
        y += g0 * X + g1 * Y + g2 * Z;
        ga3(a->Gw, up, &g0, &g1, &g2);
        z += g0 * X + g1 * Y + g2 * Z;
      }
      const vd e = 0.5 * (x * x + y * y + z * z), KP = 0.5 * (uP * uP + vP * vP + wP * wP), KN = 0.5 * (uN * uN + vN * vN + wN * wN);
      vd sP = -F * (e - KP), sN = F * (e - KN);
      if (visc) {
        const vd c = ld(P->fw + k), d = 1 - c;
        const vd D = (a->muf ? ga(a->muf, f) : c * (ga(a->mu, iP) + ga(a->mut, iP)) + d * (ga(a->mu, iN) + ga(a->mut, iN))) * ld(P->gD + k);
        const vd W = D * ((uN - uP) * (c * uP + d * uN) + (vN - vP) * (c * vP + d * vN) + (wN - wP) * (c * wP + d * wN));
        sP += W;
        sN -= W;
      }
      for (int i = 0; i < 4; i++) {
        B[P->lP[k + i]] += sP[i];
        B[P->lN[k + i]] += sN[i];
      }
    }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], i = f - P->o.nInt, l = P->hl[h], c = ord[l];
    const double U = a->ub[i], V = a->vb[i], W = a->wb[i], u = a->u[c], v = a->v[c], w = a->w[c];
    if (a->kind[i] == WALL && !(a->fix[i] & 5)) B[l] += a->q[i] * g[BG_SM];
    if (!comp) continue;
    if (a->md[f] < 0) B[l] -= a->md[f] * (0.5 * (U * U + V * V + W * W) - 0.5 * (u * u + v * v + w * w));
    if (visc && a->kind[i] == WALL && a->mw[i] != 0 && (U != 0 || V != 0 || W != 0)) B[l] += a->mw[i] * g[BG_GD] * ((U - u) * U + (V - v) * V + (W - w) * W);
  }
  for (int i = 0; i < m; i++) {
    const int c = ord[i];
    double s = B[i] / n->cp / a->V[c];
    if (a->qz) s += a->qz[a->cz[c]] / n->cp;
    if (comp && n->t0 != 0) {
#define KIN(x, y, z) (0.5 * ((x) * (x) + (y) * (y) + (z) * (z)))
      const double K = KIN(a->u[c], a->v[c], a->w[c]);
      s += (n->t0 * a->p[c] - n->t1 * a->o1p[c] - n->t2 * a->o2p[c]) / n->cp;
      s -= (n->t1 * a->o1rho[c] * (K - KIN(a->o1u[c], a->o1v[c], a->o1w[c])) + n->t2 * a->o2rho[c] * (K - KIN(a->o2u[c], a->o2v[c], a->o2w[c]))) / n->cp;
#undef KIN
    } else if (!comp && visc && n->heating != 0) {
      const double S = strain_of(a->Gu + 3 * (size_t)c, a->Gv + 3 * (size_t)c, a->Gw ? a->Gw + 3 * (size_t)c : 0, P->axi ? a->v[c] / a->cy[c] : 0);
      s += (a->mu[c] + a->mut[c]) * S * S / n->cp;
    }
    a->Su[c] = s;
    a->Sp[c] = 0;
    a->gam[c] = n->k0 + a->mut[c] / n->Prt;
  }
}
static void k_energySrc(Call *c) {
  EnA a = {.P = (Plan *)c->h, .n = NUMBERS(EnQ, c)};
  int i_ = 0;
  EN_A(KA_LOAD)
  const int comp = a.n.comp != 0;
  if (!a.P->geo || ((comp || a.n.heating != 0) && (!a.Gu || !a.Gv)) || (comp && !a.Gw) || (comp && a.n.t0 != 0 && (!a.o1p || !a.o2p || !a.o1rho || !a.o2rho || !a.o1u || !a.o2u))) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, en_task, &a);
}

/* ================= properties ================= */
#define PR_A(X) X(MD, rho, "dN") X(MD, mu, "dN") X(CD, T, "dN") X(CD, p, "dN") X(CD, S, "dN?")
#define PR_Q(X) X(gas) X(al) X(force) X(pop) X(R) X(visc) X(mu0) X(n)
/* visc: 0 leave alone, 1 constant mu0, 2 Sutherland (air), 3 power law in the strain rate S */
typedef struct {
  PR_Q(KQ_FIELD)
} PrQ;
typedef struct {
  Plan *P;
  PrQ q;
  PR_A(KA_FIELD)
} PrA;
static void pr_task(void *a_, int b, int t) {
  (void)t;
  const PrA *a = a_;
  const PrQ *q = &a->q;
  RANGE(a->P, b, i0, i1);
  if (q->gas != 0)
    for (int i = i0; i < i1; i++) {
      const double r = dmax(a->p[i] + q->pop, 0.02 * q->pop) / (q->R * a->T[i]);
      a->rho[i] = q->force != 0 ? r : a->rho[i] + q->al * (r - a->rho[i]);
    }
  if (q->visc == 1)
    for (int i = i0; i < i1; i++) a->mu[i] = q->mu0;
  else if (q->visc == 2)
    for (int i = i0; i < i1; i++) {
      const double x = a->T[i] / 273.11;
      a->mu[i] = 1.716e-5 * (x * sqrt(x)) * (273.11 + 110.56) / (a->T[i] + 110.56);
    }
  else if (q->visc == 3)
    for (int i = i0; i < i1; i++) a->mu[i] = dmin(1e3 * q->mu0, dmax(1e-3 * q->mu0, q->mu0 * spow(dmax(a->S[i], 1e-4), q->n - 1)));
}
static void k_props(Call *c) {
  PrA a = {.P = (Plan *)c->h, .q = NUMBERS(PrQ, c)};
  int i_ = 0;
  PR_A(KA_LOAD)
  if (a.q.visc == 3 && !a.S) {
    c->err = "strain rate missing";
    return;
  }
  par(a.P->nB, pr_task, &a);
}

/* ================= strain rate, vorticity, and the WALE viscosity of large-eddy runs, from the gradients there are ================= */
#define RA_A(X)                                                                                                                                      \
  X(CD, Gu, "d3") X(CD, Gv, "d3") X(CD, Gw, "d3?") X(CD, v, "dN") X(CD, cy, "dN") X(MD, S, "dN?") X(MD, O, "dN?") X(MD, mutOut, "dN?")              \
  X(CD, rho, "dN") X(CD, wd, "dN?") X(CD, pV, "dN")
#define RA_Q(X) X(dim)
typedef struct {
  RA_Q(KQ_FIELD)
} RaQ;
typedef struct {
  Plan *P;
  RaQ q;
  RA_A(KA_FIELD)
} RaA;
static void ra_task(void *a_, int b, int t) {
  (void)t;
  const RaA *a = a_;
  const int axi = a->P->axi;
  static const double none[3] = {0, 0, 0};
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i++) {
    const double *A = a->Gu + 3 * (size_t)i, *B = a->Gv + 3 * (size_t)i, *C = a->Gw ? a->Gw + 3 * (size_t)i : none;
    if (a->S) a->S[i] = strain_of(A, B, C, axi ? a->v[i] / a->cy[i] : 0);
    if (a->O) {
      const double p = B[0] - A[1], q = C[0] - A[2], r = C[1] - B[2];
      a->O[i] = sqrt(p * p + q * q + r * r);
    }
    if (a->mutOut) {
      const double *g[3] = {A, B, C};
      double h[3][3], sd = 0, ss = 0;
      for (int k = 0; k < 3; k++)
        for (int j = 0; j < 3; j++) h[k][j] = g[k][0] * A[j] + g[k][1] * B[j] + g[k][2] * C[j];
      const double tr = (h[0][0] + h[1][1] + h[2][2]) / 3;
      for (int k = 0; k < 3; k++)
        for (int j = 0; j < 3; j++) {
          const double x = 0.5 * (h[k][j] + h[j][k]) - (k == j ? tr : 0), y = 0.5 * (g[k][j] + g[j][k]);
          sd += x * x;
          ss += y * y;
        }
      const double L = dmin(KAPPA * a->wd[i], 0.325 * spow(a->pV[i], 1 / a->q.dim)), q4 = sqrt(sd), den = ss * ss * sqrt(ss) + sd * sqrt(q4);
      a->mutOut[i] = den > 1e-60 ? a->rho[i] * L * L * (sd * q4) / den : 0;
    }
  }
}
static void k_rates(Call *c) {
  RaA a = {.P = (Plan *)c->h, .q = NUMBERS(RaQ, c)};
  int i_ = 0;
  RA_A(KA_LOAD)
  if (a.mutOut && !a.wd) {
    c->err = "wall distance missing";
    return;
  }
  par(a.P->nB, ra_task, &a);
}

/* ================= tracer: diffusivity, empty sources ================= */
#define TR_A(X) X(CD, rho, "dN") X(CD, mut, "dN") X(MD, gam, "dN") X(MD, Su, "dN") X(MD, Sp, "dN")
#define TR_Q(X) X(Dm) X(Sct)
typedef struct {
  TR_Q(KQ_FIELD)
} TrQ;
typedef struct {
  Plan *P;
  TrQ q;
  TR_A(KA_FIELD)
} TrA;
static void tr_task(void *a_, int b, int t) {
  (void)t;
  const TrA *a = a_;
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i++) {
    a->gam[i] = a->rho[i] * a->q.Dm + a->mut[i] / a->q.Sct;
    a->Su[i] = a->Sp[i] = 0;
  }
}
static void k_tracer(Call *c) {
  TrA a = {.P = (Plan *)c->h, .q = NUMBERS(TrQ, c)};
  int i_ = 0;
  TR_A(KA_LOAD)
  par(a.P->nB, tr_task, &a);
}

/* ================= second PISO corrector: what the neighbours' velocity corrections add ================= */
#define PI_A(X)                                                                                                                                      \
  X(CI, ia, "i*") X(CI, ja, "iZ") X(CD, a, "dZ") X(CD, d, "dN") X(CD, du, "dN") X(CD, dv, "dN") X(CD, dw, "dN") X(MD, u, "dN") X(MD, v, "dN")        \
  X(MD, w, "dN") X(MD, sx, "dN") X(MD, sy, "dN") X(MD, sz, "dN") X(MD, md, "dF") X(CD, rf, "dF")
typedef struct {
  Plan *P;
  PI_A(KA_FIELD)
} PiA;
static void pi_cells(void *a_, int b, int t) {
  (void)t;
  const PiA *a = a_;
  RANGE(a->P, b, i0, i1);
  for (int c = i0; c < i1; c++) {
    double x = 0, y = 0, z = 0;
    for (int k = a->ia[c]; k < a->ia[c + 1]; k++) {
      const double q = a->a[k];
      const int n = a->ja[k];
      x -= q * a->du[n];
      y -= q * a->dv[n];
      z -= q * a->dw[n];
    }
    a->u[c] += a->sx[c] = x / a->d[c];
    a->v[c] += a->sy[c] = y / a->d[c];
    a->w[c] += a->sz[c] = z / a->d[c];
  }
}
static void pi_faces(void *a_, int b, int t) {
  (void)t;
  const PiA *a = a_;
  const Plan *P = a->P;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k++) {
    if (!P->own[k]) continue;
    const int f = P->ff[k], O = P->fP[k], N = P->fN[k];
    const double q = P->fw[k], r = 1 - q;
    a->md[f] += a->rf[f] * ((q * a->sx[O] + r * a->sx[N]) * P->Sx[k] + (q * a->sy[O] + r * a->sy[N]) * P->Sy[k] + (q * a->sz[O] + r * a->sz[N]) * P->Sz[k]);
  }
}
static void k_piso(Call *c) {
  PiA a = {.P = (Plan *)c->h};
  int i_ = 0;
  PI_A(KA_LOAD)
  if (!a.P->geo || c->len[0] < a.P->n + 1) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, pi_cells, &a);
  par(a.P->nB, pi_faces, &a);
}
/* face volume flux from the mass flux */
#define UF_A(X) X(CD, md, "dF") X(CD, rf, "dF") X(MD, uf, "dF") X(CD, mf, "dF?")
typedef struct {
  Plan *P;
  UF_A(KA_FIELD)
} UfA;
static void uf_task(void *a_, int b, int t) {
  (void)t;
  const UfA *a = a_;
  const int nf = a->P->o.nf, i1 = LO(nf, b + 1, a->P->nB);
  for (int f = LO(nf, b, a->P->nB); f < i1; f++) a->uf[f] = a->mf ? a->md[f] / a->rf[f] + a->mf[f] : a->md[f] / a->rf[f];
}
static void k_faceVel(Call *c) {
  UfA a = {.P = (Plan *)c->h};
  int i_ = 0;
  UF_A(KA_LOAD)
  par(a.P->nB, uf_task, &a);
}
/* copies arrays of any length: from0, to0, from1, to1, ... q: [how many pairs] */
typedef struct {
  const double *from[13];
  double *to[13];
  int len[13], n, nB;
} CpA;
static void cp_task(void *a_, int b, int t) {
  (void)t;
  const CpA *a = a_;
  for (int k = 0; k < a->n; k++) {
    const int lo = LO(a->len[k], b, a->nB), hi = LO(a->len[k], b + 1, a->nB);
    if (hi > lo) memcpy(a->to[k] + lo, a->from[k] + lo, sizeof(double) * (size_t)(hi - lo));
  }
}
static void k_copy(Call *c) {
  CpA a = {.n = (int)c->q[0]};
  int most = 0;
  if (a.n < 0 || a.n > 13) {
    c->err = "at most 13 pairs";
    return;
  }
  for (int k = 0; k < a.n; k++) {
    a.from[k] = c->p[2 * k];
    a.to[k] = c->p[2 * k + 1];
    a.len[k] = c->len[2 * k];
    if (!a.from[k] || !a.to[k] || c->len[2 * k + 1] < a.len[k]) {
      c->err = "arrays do not match";
      return;
    }
    most = imax(most, a.len[k]);
  }
  a.nB = imax(1, imin(128, most / 4096));
  par(a.nB, cp_task, &a);
}
