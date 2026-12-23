/* Pressure correction and scalar transport: the loops of pcorr() and scalar() in solver.js */
#include "core.h"

/* change of outward mass flux per unit rise of cell pressure at a pressure boundary */
INL double out_coef(int kind, double r, double K, double md, double S) {
  if (kind != PIN) return r * K;
  if (S == 0) S = 1e-300;
  return r * K / (1 + K * dmax(0, -md) / (S * S)); /* total pressure held: faster inflow also lowers the face pressure */
}

/* ================= assembly ================= */
#define PCA_A(X)                                                                                                                                     \
  X(CD, D, "dN") X(CD, md, "dF") X(CD, rf, "dF") X(CD, T, "dN") X(MD, ap, "dZ") X(MD, dp, "dN") X(MD, bb, "dN") X(CI, pO, "iI") X(CI, pN, "iI")      \
  X(CD, rhob, "dB") X(CB, kind, "bB") X(CB, fix, "bB") X(CD, rho, "dN") X(CD, V, "dN") X(CD, msrc, "dN?") X(CD, o1rho, "dN?") X(CD, o2rho, "dN?")   \
  X(CD, m1, "dN?") X(CD, m2, "dN?")
#define PCA_Q(X) X(alp) X(comp) X(R) X(damp) X(t0) X(t1) X(t2) X(ale) X(store)
typedef struct {
  PCA_Q(KQ_FIELD)
} PcaQ;
typedef struct {
  Plan *P;
  PcaQ q;
  PCA_A(KA_FIELD)
} PcaA;
INL void pca_block(const PcaA *a, int b, int t, const int comp) {
  const Plan *P = a->P;
  const PcaQ *q = &a->q;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *RESTRICT ord = P->ord + r0;
  v2d *RESTRICT B = scratch(t, sizeof(v2d) * (size_t)(n + 1)); /* right side, diagonal */
  memset(B, 0, sizeof(v2d) * (size_t)(n + 1));
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    const uint16_t *lP = P->lP + k, *lN = P->lN + k;
    const vd fw = ld(P->fw + k), md = ga(a->md, f), rf = ga(a->rf, f), g = rf * (fw * ga(a->D, iP) + (1 - fw) * ga(a->D, iN)) * ld(P->gD + k);
    vd aO = -g, aN = -g, dP = g, dN = g;
    if (comp) {
      const vd U = md / rf, zero = sp(0);
      const vl fwd = U >= 0;
      const vd F = q->alp * U / (q->R * sel(fwd, ga(a->T, iP), ga(a->T, iN)));
      dP += sel(fwd, F, zero);
      aN -= sel(fwd, F, zero);
      dN -= sel(fwd, zero, F);
      aO += sel(fwd, zero, F);
      if (q->damp != 0) { /* pseudo-time damping in step with the momentum relaxation */
        const vd W = q->damp * vabs(U) / q->R;
        dP += W / ga(a->T, iP);
        dN += W / ga(a->T, iN);
      }
    }
    for (int i = 0; i < 4; i++) {
      if (lP[i] < n) a->ap[a->pO[f[i]]] = aO[i];
      if (lN[i] < n) a->ap[a->pN[f[i]]] = aN[i];
      B[lP[i]] += (v2d){-md[i], dP[i]};
      B[lN[i]] += (v2d){md[i], dN[i]};
    }
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], l = P->hl[h], c = ord[l], i = f - P->o.nInt, k = a->kind[i];
    double d = 0;
    if (k == POUT || k == PIN || k == FAR) {
      if (a->fix[i] == 2) d = out_coef(k, a->rhob[i], a->D[c] * g[BG_GD], a->md[f], g[BG_SM]);
      else if (a->fix[i] == 1) d = q->alp * dmax(0, a->md[f] / a->rhob[i]) / (q->R * a->T[c]);
    }
    B[l] += (v2d){-a->md[f], d};
  }
  for (int i = 0; i < n; i++) {
    const int c = ord[i];
    double r = B[i][0], d = B[i][1];
    const double V = a->V[c];
    if (q->t0 != 0) {
      if (q->ale != 0) {
        if (comp) d += q->t0 * V / (q->R * a->T[c]);
        r -= q->t0 * a->rho[c] * V - q->t1 * a->m1[c] - q->t2 * a->m2[c];
      } else if (comp) {
        d += q->alp * q->t0 * V / (q->R * a->T[c]);
        r -= V * (q->t0 * a->rho[c] - q->t1 * a->o1rho[c] - q->t2 * a->o2rho[c]);
      }
    }
    if (a->msrc) r += a->msrc[c];
    if (q->store != 0) r -= V * (q->t0 * a->rho[c] - q->t1 * a->o1rho[c] - q->t2 * a->o2rho[c]);
    a->bb[c] = r;
    a->dp[c] = d;
  }
}
static void pca_task(void *a_, int b, int t) {
  const PcaA *a = a_;
  if (a->q.comp != 0) pca_block(a, b, t, 1);
  else pca_block(a, b, t, 0);
}
static void k_pcAsm(Call *c) {
  PcaA a = {.P = (Plan *)c->h, .q = NUMBERS(PcaQ, c)};
  int i_ = 0;
  PCA_A(KA_LOAD)
  const int old = a.q.t0 != 0 && (a.q.comp != 0 || a.q.store != 0) && a.q.ale == 0;
  if (!a.P->geo || (old && (!a.o1rho || !a.o2rho)) || (a.q.ale != 0 && a.q.t0 != 0 && (!a.m1 || !a.m2))) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, pca_task, &a);
}

/* ================= sum of a source and removal of its mean where nothing sets the pressure ================= */
#define PCM_A(X) X(MD, bb, "dN") X(CB, solid, "bN?") X(MD, pc, "dN")
#define PCM_Q(X) X(cells) X(level)
typedef struct {
  PCM_Q(KQ_FIELD)
} PcmQ;
typedef struct {
  Plan *P;
  PcmQ q;
  double mean;
  PCM_A(KA_FIELD)
} PcmA;
static void pcm_sum(void *a_, int b, int t) {
  (void)t;
  const PcmA *a = a_;
  RANGE(a->P, b, i0, i1);
  double s = 0, r = 0;
  for (int i = i0; i < i1; i++) {
    r += fabs(a->bb[i]);
    s += a->bb[i];
    a->pc[i] = 0;
  }
  a->P->part[8 * b] = r;
  a->P->part[8 * b + 1] = s;
}
static void pcm_sub(void *a_, int b, int t) {
  (void)t;
  const PcmA *a = a_;
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i++)
    if (!a->solid || !a->solid[i]) a->bb[i] -= a->mean;
}
/* cells: how many share the mean; level 0: leave the mean in. pc is set to zero. -> sum of |b| */
static void k_pcMean(Call *c) {
  PcmA a = {.P = (Plan *)c->h, .q = NUMBERS(PcmQ, c)};
  int i_ = 0;
  PCM_A(KA_LOAD)
  par(a.P->nB, pcm_sum, &a);
  c->q[0] = part_sum(a.P, 0);
  if (a.q.level != 0) {
    a.mean = part_sum(a.P, 1) / a.q.cells;
    par(a.P->nB, pcm_sub, &a);
  }
}

/* ================= speed held within what the gas can reach =================
   -> how many cells are held (or stand at the lowest temperature), and the fastest of them. A run that never gets there is not touched. */
#define BND_A(X) X(MD, u, "dN") X(MD, v, "dN") X(MD, w, "dN") X(CD, T, "dN")
#define BND_Q(X) X(u) X(T)
typedef struct {
  BND_Q(KQ_FIELD)
} BndQ;
typedef struct {
  Plan *P;
  BndQ q;
  BND_A(KA_FIELD)
} BndA;
static void bound_task(void *a_, int b, int t) {
  (void)t;
  const BndA *a = a_;
  RANGE(a->P, b, i0, i1);
  const double top = a->q.u * a->q.u, cold = a->q.T * (1 + 1e-6);
  double n = 0, most = -1, at = 0;
  for (int i = i0; i < i1; i++) {
    const double q = a->u[i] * a->u[i] + a->v[i] * a->v[i] + a->w[i] * a->w[i];
    if (!(q > top) && !(a->T[i] <= cold)) continue;
    n++;
    if (q > most) most = q, at = i;
    if (q > top) {
      const double k = a->q.u / sqrt(q);
      a->u[i] *= k;
      a->v[i] *= k;
      a->w[i] *= k;
    }
  }
  a->P->part[8 * b] = n;
  a->P->part[8 * b + 1] = most;
  a->P->part[8 * b + 2] = at;
}
static void k_bound(Call *c) {
  BndA a = {.P = (Plan *)c->h, .q = NUMBERS(BndQ, c)};
  int i_ = 0;
  BND_A(KA_LOAD)
  par(a.P->nB, bound_task, &a);
  double most = -1;
  c->q[0] = part_sum(a.P, 0);
  c->q[1] = 0;
  for (int b = 0; b < a.P->nB; b++)
    if (a.P->part[8 * b + 1] > most) most = a.P->part[8 * b + 1], c->q[1] = a.P->part[8 * b + 2];
}

/* ================= gradient of a pressure whose wall values follow from the gradient itself =================
   First with the boundary values as they are, then walls, symmetry planes, inlets and outflows get the value extrapolated from the cell, then again.
   With upd set the field is the pressure correction, and velocities and pressure are corrected in the same pass. */
#define PCE_A(X)                                                                                                                                     \
  X(MD, pc, "dN") X(MD, pcb, "dB") X(MD, G, "d3") X(CD, M, "d6") X(CD, pV, "dN") X(CB, kind, "bB") X(CB, fix, "bB") X(CD, D, "dN?") X(MD, du, "dN?") \
  X(MD, dv, "dN?") X(MD, dw, "dN?") X(MD, u, "dN?") X(MD, v, "dN?") X(MD, w, "dN?") X(MD, p, "dN?") X(MD, rho, "dN?") X(CD, T, "dN?")
#define PCE_Q(X) X(upd) X(gg) X(alp) X(comp) X(pop) X(R) X(t0) X(shift) X(ref)
typedef struct {
  PCE_Q(KQ_FIELD)
} PceQ;
typedef struct {
  Plan *P;
  PceQ q;
  double p0;
  PCE_A(KA_FIELD)
} PceA;
INL vd mapped(const PceA *a, int c, vd s, const int gg) {
  if (gg) return s / sp(a->pV[c]);
  const double *m = a->M + 6 * (size_t)c, A = s[0], B = s[1], D = s[2];
  return (vd){m[0] * A + m[1] * B + m[2] * D, m[1] * A + m[3] * B + m[4] * D, m[2] * A + m[4] * B + m[5] * D, 0};
}
INL vd edge(const double *g, double phi, double v, const int gg) {
  if (gg) return sp(v) * (vd){g[BG_PX], g[BG_PY], g[BG_SZ], 0};
  const double x = g[BG_RX], y = g[BG_RY], z = g[BG_RZ];
  return sp((v - phi) / (x * x + y * y + z * z)) * (vd){x, y, z, 0};
}
INL void pce_block(const PceA *a, int b, int t, const int gg, const int two) {
  const Plan *P = a->P;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *RESTRICT ord = P->ord + r0, h0 = P->hs[b], h1 = P->hs[b + 1], upd = a->q.upd != 0;
  vd *RESTRICT s = scratch(t, sizeof(vd) * 2 * (size_t)(n + 1)), *RESTRICT s1 = s + n + 1;
  memset(s, 0, sizeof(vd) * (size_t)(n + 1));
  const double *RESTRICT phi = a->pc;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const vd A = ga(phi, P->fP + k), B = ga(phi, P->fN + k);
    vd x, y, z = sp(0), v;
    if (gg) {
      const vd fw = ld(P->fw + k);
      x = ld(P->pSx + k);
      y = ld(P->pSy + k);
      if (!two) z = ld(P->Sz + k);
      v = fw * A + (1 - fw) * B;
    } else {
      x = ld(P->rPx + k) - ld(P->rNx + k);
      y = ld(P->rPy + k) - ld(P->rNy + k);
      vd r2 = x * x + y * y;
      if (!two) {
        z = ld(P->rPz + k) - ld(P->rNz + k);
        r2 = r2 + z * z;
      }
      v = (B - A) / r2;
    }
    vd g[4] = {v * x, v * y, v * z, sp(0)};
    tr4(g, g + 1, g + 2, g + 3);
    const uint16_t *lP = P->lP + k, *lN = P->lN + k;
    for (int i = 0; i < 4; i++) {
      s[lP[i]] += g[i];
      if (gg) s[lN[i]] -= g[i];
      else s[lN[i]] += g[i];
    }
  }
  const int nInt = P->o.nInt;
  if (upd)
    for (int h = h0; h < h1; h++) {
      const int i = P->hf[h] - nInt;
      a->pcb[i] = a->fix[i] == 2 && a->kind[i] != WALL ? 0 : phi[ord[P->hl[h]]];
    }
  for (int h = h0; h < h1; h++) s1[P->hl[h]] = s[P->hl[h]];
  for (int h = h0; h < h1; h++) {
    const int l = P->hl[h];
    s1[l] += edge(P->bgeo + (size_t)BG_N * h, phi[ord[l]], a->pcb[P->hf[h] - nInt], gg);
  }
  for (int h = h0; h < h1; h++) {
    const int l = P->hl[h], c = ord[l], i = P->hf[h] - nInt, k = a->kind[i];
    const double *g = P->bgeo + (size_t)BG_N * h;
    if (k == WALL || k == SYM || k == INLET || k == OUTF) {
      const vd G = mapped(a, c, s1[l], gg);
      a->pcb[i] = phi[c] + G[0] * g[BG_RX] + G[1] * g[BG_RY] + G[2] * g[BG_RZ];
    }
    s[l] += edge(g, phi[c], a->pcb[i], gg);
  }
  const int comp = a->q.comp != 0;
  for (int i = 0; i < n; i++) {
    const int c = ord[i];
    const vd G = mapped(a, c, s[i], gg);
    double *o = a->G + 3 * (size_t)c;
    o[0] = G[0];
    o[1] = G[1];
    o[2] = G[2];
    if (upd) {
      const double D = a->D[c], x = -D * G[0], y = -D * G[1], z = -D * G[2];
      a->du[c] = x;
      a->dv[c] = y;
      a->dw[c] = z;
      a->u[c] += x;
      a->v[c] += y;
      a->w[c] += z;
      double d = a->q.alp * phi[c];
      if (comp) { /* gas: at most 30% of the absolute pressure per iteration */
        const double m = 0.3 * (a->p[c] + a->q.pop);
        d = d > m ? m : d < -m ? -m : d;
        if (a->q.t0 != 0) a->rho[c] += d / (a->q.R * a->T[c]);
      }
      a->p[c] += d;
      if (a->q.shift != 0) a->p[c] -= a->p0;
    }
  }
}
static void pce_task(void *a_, int b, int t) {
  const PceA *a = a_;
  if (a->q.gg != 0) pce_block(a, b, t, 1, 0);
  else if (a->P->two) pce_block(a, b, t, 0, 1);
  else pce_block(a, b, t, 0, 0);
}
static void pce_shift(void *a_, int b, int t) {
  (void)t;
  const PceA *a = a_;
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i++) a->pc[i] -= a->p0;
}
static void k_pcEnd(Call *c) {
  PceA a = {.P = (Plan *)c->h, .q = NUMBERS(PceQ, c)};
  int i_ = 0;
  PCE_A(KA_LOAD)
  if (!a.P->geo || (a.q.upd != 0 && (!a.D || !a.du || !a.dv || !a.dw || !a.u || !a.v || !a.w || !a.p || (a.q.comp != 0 && (!a.rho || !a.T))))) {
    c->err = "not ready";
    return;
  }
  if (a.q.shift != 0) { /* the level of the pressure is free: keep the reference cell at zero */
    const int r = (int)a.q.ref;
    if (r < 0 || r >= a.P->n) {
      c->err = "reference cell outside the mesh";
      return;
    }
    a.p0 = a.pc[r];
    par(a.P->nB, pce_shift, &a);
    a.p0 = a.p[r] + a.q.alp * a.pc[r];
  }
  par(a.P->nB, pce_task, &a);
}

/* ================= corrected face fluxes ================= */
#define PCF_A(X)                                                                                                                                     \
  X(CD, pc, "dN") X(CD, D, "dN") X(CD, ap, "dZ") X(CI, pO, "iI") X(CI, pN, "iI") X(MD, md, "dF") X(CD, rf, "dF") X(MD, uf, "dF") X(MD, ubar, "dF")   \
  X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, Gu, "d3") X(CD, Gv, "d3") X(CD, Gw, "d3?") X(CD, T, "dN") X(CD, mf, "dF?") X(CD, rhob, "dB")    \
  X(CD, Sm, "dF") X(CB, kind, "bB") X(CB, fix, "bB")
#define PCF_Q(X) X(alp) X(R) X(setuf) X(closed)
typedef struct {
  PCF_Q(KQ_FIELD)
} PcfQ;
typedef struct {
  Plan *P;
  PcfQ q;
  PCF_A(KA_FIELD)
} PcfA;
INL vd ga_own(const double *p, const int *i, const uint8_t *own) { /* faces another block looks after may be changing right now: leave them alone */
  return (vd){own[0] ? p[i[0]] : 0, own[1] ? p[i[1]] : 0, own[2] ? p[i[2]] : 0, own[3] ? p[i[3]] : 0};
}
INL void pcf_block(const PcfA *a, int b, const int two, const int skew) {
  const Plan *P = a->P;
  const int setuf = a->q.setuf != 0, closed = a->q.closed != 0;
  double ref = 0, all = 0;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const uint8_t *own = P->own + k;
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    if (!(own[0] | own[1] | own[2] | own[3])) continue;
    const vd ub = face_u(P, k, a->u, a->v, a->w, a->Gu, a->Gv, a->Gw, two, skew);
    const vd aO = {a->ap[a->pO[f[0]]], a->ap[a->pO[f[1]]], a->ap[a->pO[f[2]]], a->ap[a->pO[f[3]]]};
    const vd aN = {a->ap[a->pN[f[0]]], a->ap[a->pN[f[1]]], a->ap[a->pN[f[2]]], a->ap[a->pN[f[3]]]};
    const vd m = ga_own(a->md, f, own) + (aO * ga(a->pc, iN) - aN * ga(a->pc, iP)), rf = ga(a->rf, f), U = m / rf;
    for (int i = 0; i < 4; i++)
      if (own[i]) {
        a->md[f[i]] = m[i];
        a->ubar[f[i]] = ub[i];
        if (setuf) a->uf[f[i]] = a->mf ? U[i] + a->mf[f[i]] : U[i];
        if (closed) all += rf[i] * a->Sm[f[i]];
      }
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], c = P->ord[P->A.bs[b] + P->hl[h]], i = f - P->o.nInt, k = a->kind[i];
    double md = a->md[f];
    if (k == POUT || k == PIN || k == FAR) {
      if (a->fix[i] == 2) md += out_coef(k, a->rhob[i], a->D[c] * g[BG_GD], md, g[BG_SM]) * a->pc[c];
      else if (a->fix[i] == 1) md += a->q.alp * dmax(0, md / a->rhob[i]) / (a->q.R * a->T[c]) * a->pc[c];
      a->md[f] = md;
    }
    a->ubar[f] = a->u[c] * g[BG_SX] + a->v[c] * g[BG_SY] + a->w[c] * g[BG_SZ];
    if (setuf) a->uf[f] = md / a->rf[f] + (a->mf ? a->mf[f] : 0);
    if (md < 0) ref -= md;
  }
  P->part[8 * b] = ref;
  P->part[8 * b + 1] = all;
}
static void pcf_task(void *a_, int b, int t) {
  (void)t;
  const PcfA *a = a_;
  const int two = a->P->two, skew = a->P->skew;
  if (two) {
    if (skew) pcf_block(a, b, 1, 1);
    else pcf_block(a, b, 1, 0);
  } else if (skew) pcf_block(a, b, 0, 1);
  else pcf_block(a, b, 0, 0);
}
/* -> mass flow in through the boundary; sum of density times area over the interior faces when closed is set */
static void k_pcFaces(Call *c) {
  PcfA a = {.P = (Plan *)c->h, .q = NUMBERS(PcfQ, c)};
  int i_ = 0;
  PCF_A(KA_LOAD)
  if (!a.P->geo || (!a.P->two && !a.Gw)) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, pcf_task, &a);
  c->q[0] = part_sum(a.P, 0);
  c->q[1] = part_sum(a.P, 1);
}

/* ================= scalar transport: assembly, residual and relaxation in one pass ================= */
#define SCA_A(X)                                                                                                                                     \
  X(CD, phi, "dN") X(CD, phb, "dB") X(CD, gam, "dN") X(CD, gf, "dI?") X(CD, md, "dF") X(CD, G, "d3") X(CD, Su, "dN") X(CD, Sp, "dN") X(CD, V, "dN")  \
  X(MD, a, "dZ") X(MD, d, "dN") X(MD, b, "dN") X(CI, pO, "iI") X(CI, pN, "iI") X(CD, gb, "dB") X(CB, held, "bB") X(CD, txD, "dB?")                   \
  X(CD, txB, "dB?") X(CB, kind, "bB") X(CD, pin, "dN?") X(CD, thr, "dN?") X(CD, o1, "dN?") X(CD, o2, "dN?") X(CD, r1, "dN?") X(CD, r2, "dN?")
#define SCA_Q(X) X(pos) X(ho) X(t0) X(t1) X(t2) X(ale) X(al) X(local) X(pace) X(floor) X(raw) X(decay)
typedef struct {
  SCA_Q(KQ_FIELD)
} ScaQ;
typedef struct {
  Plan *P;
  ScaQ q;
  SCA_A(KA_FIELD)
} ScaA;
INL void sca_block(const ScaA *a, int b, int t, const int two, const int pos, const int ho) {
  const Plan *P = a->P;
  const ScaQ *q = &a->q;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *RESTRICT ord = P->ord + r0, raw = q->raw != 0;
  vd *RESTRICT B = scratch(t, sizeof(vd) * (size_t)(n + 1)); /* right side, diagonal, sum of a phi of the neighbours */
  memset(B, 0, sizeof(vd) * (size_t)(n + 1));
  const double *pin = a->pin;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    const uint16_t *lP = P->lP + k, *lN = P->lN + k;
    const vd zero = sp(0), F = ga(a->md, f), x = ld(P->fw + k), y = 1 - x, gD = ld(P->gD + k);
    const vd g = a->gf ? ga(a->gf, f) : x * ga(a->gam, iP) + y * ga(a->gam, iN), D = g * gD, aO = D + vmax(-F, zero), aN = D + vmax(F, zero);
    const vd fP = ga(a->phi, iP), fN = ga(a->phi, iN);
    vd p0, p1, p2, n0, n1, n2;
    ga3(a->G, iP, &p0, &p1, &p2);
    ga3(a->G, iN, &n0, &n1, &n2);
    const vd rPx = ld(P->rPx + k), rPy = ld(P->rPy + k), rNx = ld(P->rNx + k), rNy = ld(P->rNy + k);
    vd z = (x * p0 + y * n0) * (ld(P->Sx + k) - gD * (rPx - rNx)) + (x * p1 + y * n1) * (ld(P->Sy + k) - gD * (rPy - rNy));
    vd up = sel(F >= 0, p0 * rPx + p1 * rPy, n0 * rNx + n1 * rNy);
    if (!two) {
      const vd rPz = ld(P->rPz + k), rNz = ld(P->rNz + k);
      z = z + (x * p2 + y * n2) * (ld(P->Sz + k) - gD * (rPz - rNz));
      up = sel(F >= 0, p0 * rPx + p1 * rPy + p2 * rPz, n0 * rNx + n1 * rNy + n2 * rNz);
    }
    z = g * z;
    if (pos) { /* on skewed faces the cross term must not outweigh the direct one, or it can drive the value below zero */
      const vd c = 0.5 * D * vabs(fN - fP);
      z = sel(z > c, c, sel(z < -c, -c, z));
    }
    if (ho) z -= F * up;
    vd vP = fP, vN = fN, oP = -aO, oN = -aN;
    if (pin) {
      const vd pP = ga(pin, iP), pN = ga(pin, iN);
      vP = sel(pP > 0, pP, fP);
      vN = sel(pN > 0, pN, fN);
      oP = sel(pP > 0, zero, oP);
      oN = sel(pN > 0, zero, oN);
    }
    for (int i = 0; i < 4; i++) {
      if (lP[i] < n) a->a[a->pO[f[i]]] = oP[i];
      if (lN[i] < n) a->a[a->pN[f[i]]] = oN[i];
    }
    scatter(B, lP, z, aO, aO * vN, zero);
    scatter(B, lN, -z, aN, aN * vP, zero);
  }
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], l = P->hl[h], i = f - P->o.nInt;
    if (a->txD && a->kind[i] == WALL) {
      B[l] += (vd){a->txB[i], a->txD[i], 0, 0};
      continue;
    }
    const int held = a->held[i];
    const double k = held ? a->gb[i] * g[BG_GD] : 0, v = k + dmax(-a->md[f], 0);
    double r = v * a->phb[i];
    B[l] += (vd){r, v, 0, 0};
    if (held) { /* the cell centre is not straight behind the face centre */
      const double X = g[BG_RX] - g[BG_DX], Y = g[BG_RY] - g[BG_DY], Z = g[BG_RZ] - g[BG_DZ], L = fabs(g[BG_DX]) + fabs(g[BG_DY]) + fabs(g[BG_DZ]);
      if (fabs(X) + fabs(Y) + fabs(Z) > 1e-7 * L) {
        const double *G = a->G + 3 * (size_t)ord[l];
        B[l] -= (vd){k * (G[0] * X + G[1] * Y + G[2] * Z), 0, 0, 0};
      }
    }
  }
  double r = 0, s = 0;
  const double h = 1 / q->al - 1, ph = q->pace * h;
  const int local = q->local != 0;
  for (int i = 0; i < n; i++) {
    const int c = ord[i];
    if (pin && pin[c] > 0) {
      a->d[c] = 1;
      a->b[c] = pin[c];
      continue;
    }
    const double V = a->V[c], f = a->phi[c];
    double B0 = B[i][0] + a->Su[c] * V, d = B[i][1] + a->Sp[c] * V;
    if (q->t0 != 0) {
      const double m1 = q->ale != 0 ? q->t1 * a->r1[c] : q->t1 * a->r1[c] * V, m2 = q->ale != 0 ? q->t2 * a->r2[c] : q->t2 * a->r2[c] * V;
      d += m1 + m2;
      B0 += m1 * a->o1[c] + m2 * a->o2[c];
    }
    if (!raw) {
      r += fabs(B0 - d * f + B[i][2]);
      s += fabs(d * f);
      double k = local ? dmin(h, dmax(ph * a->thr[c] / d, q->floor)) : h;
      if (local && q->decay != 0) k = dmax(k, h * dmin(1, 1.5 * a->Sp[c] * V / d)); /* where decay outpaces the flow through the cell */
      const double D = d * (1 + k);
      B0 += (D - d) * f;
      d = D;
    }
    a->b[c] = B0;
    a->d[c] = d;
  }
  P->part[8 * b] = r;
  P->part[8 * b + 1] = s;
}
static void sca_task(void *a_, int b, int t) {
  const ScaA *a = a_;
  const int two = a->P->two, pos = a->q.pos != 0, ho = a->q.ho != 0;
  if (two && pos && ho) sca_block(a, b, t, 1, 1, 1);
  else if (!two && pos && ho) sca_block(a, b, t, 0, 1, 1);
  else if (two) sca_block(a, b, t, 1, pos, ho);
  else sca_block(a, b, t, 0, pos, ho);
}
#define PINS_A(X) X(MD, phi, "dN") X(CD, pin, "dN?") X(MD, was, "dN?")
typedef struct {
  Plan *P;
  PINS_A(KA_FIELD)
} PinA;
static void pin_task(void *a_, int b, int t) {
  (void)t;
  const PinA *a = a_;
  RANGE(a->P, b, i0, i1);
  if (a->pin)
    for (int i = i0; i < i1; i++)
      if (a->pin[i] > 0) a->phi[i] = a->pin[i];
  if (a->was) memcpy(a->was + i0, a->phi + i0, sizeof(double) * (size_t)(i1 - i0));
}
/* -> residual. raw: leave out residual and relaxation (the thermal add-on does its own) */
static void k_scalar(Call *c) {
  ScaA a = {.P = (Plan *)c->h, .q = NUMBERS(ScaQ, c)};
  int i_ = 0;
  SCA_A(KA_LOAD)
  if (!a.P->geo || (a.q.t0 != 0 && (!a.o1 || !a.o2 || !a.r1 || !a.r2)) || (a.q.local != 0 && !a.thr) || (a.txD && !a.txB)) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, sca_task, &a);
  if (a.pin) {
    PinA p = {a.P, (double *)a.phi, a.pin, 0};
    par(a.P->nB, pin_task, &p);
  }
  c->q[0] = part_sum(a.P, 0) / dmax(part_sum(a.P, 1), 1e-30);
}
/* set pinned cells and keep a copy */
static void k_pins(Call *c) {
  PinA a = {.P = (Plan *)c->h};
  int i_ = 0;
  PINS_A(KA_LOAD)
  par(a.P->nB, pin_task, &a);
}
/* keep a solution between lo and hi times what it was, and above a floor */
#define CLIP_A(X) X(MD, phi, "dN") X(CD, was, "dN?")
#define CLIP_Q(X) X(lo) X(hi) X(least)
typedef struct {
  CLIP_Q(KQ_FIELD)
} ClipQ;
typedef struct {
  Plan *P;
  ClipQ q;
  CLIP_A(KA_FIELD)
} ClipA;
static void clip_task(void *a_, int b, int t) {
  (void)t;
  const ClipA *a = a_;
  RANGE(a->P, b, i0, i1);
  for (int i = i0; i < i1; i++) a->phi[i] = clip1(a->phi[i], a->was ? a->was[i] : 0, a->q.lo, a->was ? a->q.hi : 0, a->q.least);
}
static void k_clip(Call *c) {
  ClipA a = {.P = (Plan *)c->h, .q = NUMBERS(ClipQ, c)};
  int i_ = 0;
  CLIP_A(KA_LOAD)
  par(a.P->nB, clip_task, &a);
}
