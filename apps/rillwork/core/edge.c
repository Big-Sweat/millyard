/* Boundary values and wall laws: applyBC(), wallVisc() and wallUpdate() in solver.js.
   native.js turns the settings of every zone into numbers: zi holds whole numbers, zs says whether a parameter is a constant (-1, value in zc) or
   one of the per-face columns of cols, filled in from a formula. */
#include "vmath.h"
#define E_WALL 9.793
enum { Z_KIND, Z_SLIP, Z_HEAT, Z_TRACER, Z_IN, Z_FIRST, Z_COUNT, Z_N = 8 };           /* zi */
enum { B_U, B_V, B_W, B_T, B_S, B_P, B_TI, B_MR, B_Q, B_H, B_TINF, B_UW, B_M, B_N = 16 }; /* zs, zc */
INL double setting(const int *zs, const double *zc, const double *bv, int nb, int z, int k, int i) {
  const int s = zs[B_N * z + k];
  return s < 0 ? zc[B_N * z + k] : bv[(size_t)s * nb + i];
}
/* modified viscosity of Spalart-Allmaras for a viscosity ratio */
static double nu_tilda(double r) {
  double X = r + 5;
  for (int i = 0; i < 40; i++) {
    const double X2 = X * X, X3 = X2 * X, q = X3 + 357.911, f = X2 * X2 / q - r, d = (4 * X3 * q - 3 * X3 * X3) / (q * q);
    X = dmax(X - f / d, 0.1);
  }
  return X;
}

/* ================= velocities at inlets ================= */
#define EI_A(X)                                                                                                                                      \
  X(CI, zi, "i*") X(CI, zs, "i*") X(CD, zc, "d*") X(CD, cols, "d*?") X(const int16_t *, bz, "sB") X(CD, rhob, "dB") X(CD, Sm, "dF") X(MD, ub, "dB")    \
  X(MD, vb, "dB") X(MD, wb, "dB")
#define EI_Q(X) X(zones) X(gamma) X(R)
typedef struct {
  EI_Q(KQ_FIELD)
} EiQ;
typedef struct {
  Plan *P;
  EiQ q;
  double *area;
  EI_A(KA_FIELD)
} EiA;
static void ei_task(void *a_, int b, int t) {
  (void)t;
  const EiA *a = a_;
  const Plan *P = a->P;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const int i = P->hf[h] - P->o.nInt, z = a->bz[i], how = a->zi[Z_N * z + Z_IN];
    if (!how) continue;
#define VAL(k) setting(a->zs, a->zc, a->cols, P->o.nb, z, k, i)
    if (how == 1) { /* by components */
      a->ub[i] = VAL(B_U);
      a->vb[i] = VAL(B_V);
      a->wb[i] = P->two ? 0 : VAL(B_W);
    } else if (how == 4) { /* far field: Mach number and direction */
      const double c = sqrt(a->q.gamma * a->q.R * VAL(B_T)), x = VAL(B_U), y = VAL(B_V), w = P->two ? 0 : VAL(B_W);
      double l = sqrt(x * x + y * y + w * w);
      if (l == 0) l = 1;
      const double U = VAL(B_M) * c / l;
      a->ub[i] = U * x;
      a->vb[i] = U * y;
      a->wb[i] = U * w;
    } else { /* speed normal to the face, or a mass flow shared by area */
      const double *g = P->bgeo + (size_t)BG_N * h, S = g[BG_SM] != 0 ? g[BG_SM] : 1e-300;
      double U = VAL(B_U);
      if (how == 3) U = U / (a->area[z] != 0 ? a->area[z] : 1);
      a->ub[i] = -U * g[BG_SX] / S;
      a->vb[i] = -U * g[BG_SY] / S;
      a->wb[i] = -U * g[BG_SZ] / S;
    }
#undef VAL
  }
}
static void k_edgeIn(Call *c) {
  EiA a = {.P = (Plan *)c->h, .q = NUMBERS(EiQ, c)};
  int i_ = 0;
  EI_A(KA_LOAD)
  const int nz = (int)a.q.zones, nInt = a.P->o.nInt;
  if (!a.P->geo || c->len[0] < Z_N * nz || c->len[1] < B_N * nz || c->len[2] < B_N * nz) {
    c->err = "not ready";
    return;
  }
  a.area = calloc((size_t)nz + 1, sizeof(double));
  for (int z = 0; z < nz; z++)
    if (a.zi[Z_N * z + Z_IN] == 3)
      for (int f = a.zi[Z_N * z + Z_FIRST], e = f + a.zi[Z_N * z + Z_COUNT]; f < e; f++) a.area[z] += a.Sm[f] * a.rhob[f - nInt];
  par(a.P->nB, ei_task, &a);
  free(a.area);
}

/* ================= all other boundary values ================= */
#define EV_A(X)                                                                                                                                      \
  X(CI, zi, "i*") X(CI, zs, "i*") X(CD, zc, "d*") X(CD, cols, "d*?") X(const int16_t *, bz, "sB") X(CB, kind, "bB") X(uint8_t *, fix, "bB") X(CD, u, "dN")    \
  X(CD, v, "dN") X(CD, w, "dN") X(CD, p, "dN") X(CD, T, "dN") X(CD, k, "dN") X(CD, e, "dN") X(CD, nt, "dN") X(CD, s, "dN") X(CD, rho, "dN")         \
  X(CD, mu, "dN") X(CD, Gb, "d3?") X(CD, GT, "d3?") X(CD, gamb, "dB") X(CD, vofWall, "dB?") X(CD, txT, "dB?") X(CD, txq, "dB?") X(CD, wm, "d*?")     \
  X(CD, mf, "dF?") X(CD, DU, "dN?") X(MD, md, "dF") X(MD, ub, "dB") X(MD, vb, "dB") X(MD, wb, "dB") X(MD, pb, "dB") X(MD, Tb, "dB") X(MD, kb, "dB") X(MD, eb, "dB")   \
  X(MD, ntb, "dB") X(MD, sb, "dB") X(MD, q, "dB") X(MD, rhob, "dB") X(CD, mub, "dB")
#define EV_Q(X) X(zones) X(energy) X(inv) X(comp) X(turb) X(sst) X(pop) X(R) X(cp) X(gamma) X(Uref) X(nu0) X(have)
typedef struct {
  EV_Q(KQ_FIELD)
} EvQ;
typedef struct {
  Plan *P;
  EvQ n;
  EV_A(KA_FIELD)
} EvA;
/* static pressure, temperature and density at a pressure inlet for normal speed u (zero for outflow) */
INL void total_state(const EvQ *n, double T0, double p0, double u, double *T, double *p, double *rho) {
  u = dmin(u, 0);
  if (n->comp != 0) {
    const double t = T0 - u * u / 2 / n->cp, g = n->gamma;
    *T = t;
    *p = (p0 + n->pop) * (t == T0 ? 1 : spow(t / T0, g / (g - 1))) - n->pop;
    *rho = (*p + n->pop) / (n->R * t);
  } else {
    *T = T0;
    *p = p0 - 0.5 * *rho * u * u;
  }
}
INL double sonic_limit(double gamma, double cp, double T0) { return 0.999 * sqrt(2 * cp * T0 * (gamma - 1) / (gamma + 1)); }
/* change along the face, from the foot of the cell centre to the face centre */
INL double along_face(const double *G, const double *g) {
  const double X = g[BG_RX] - g[BG_DX], Y = g[BG_RY] - g[BG_DY], Z = g[BG_RZ] - g[BG_DZ], L = fabs(g[BG_DX]) + fabs(g[BG_DY]) + fabs(g[BG_DZ]);
  return fabs(X) + fabs(Y) + fabs(Z) > 1e-7 * L ? G[0] * X + G[1] * Y + G[2] * Z : 0;
}
static void ev_task(void *a_, int b, int t) {
  (void)t;
  const EvA *a = a_;
  const Plan *P = a->P;
  const EvQ *n = &a->n;
  const int comp = n->comp != 0, en = n->energy != 0, inv = n->inv != 0;
  uint8_t *fix = a->fix;
  double mrWas = -1, ntWas = 0;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], i = f - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]], z = a->bz[i], *zi = a->zi + Z_N * z, K = zi[Z_KIND];
    const double S = g[BG_SM] != 0 ? g[BG_SM] : 1e-300, nx = g[BG_SX] / S, ny = g[BG_SY] / S, nz = g[BG_SZ] / S, u = a->u[c], v = a->v[c], w = a->w[c];
#define VAL(k) setting(a->zs, a->zc, a->cols, P->o.nb, z, k, i)
#define PBX (a->vofWall ? a->vofWall[i] : a->Gb ? a->p[c] + a->Gb[3 * (size_t)c] * g[BG_RX] + a->Gb[3 * (size_t)c + 1] * g[BG_RY] + a->Gb[3 * (size_t)c + 2] * g[BG_RZ] : a->p[c])
#define FROM_CELL_BUT_T                                                                                                                              \
  do {                                                                                                                                               \
    a->kb[i] = a->k[c];                                                                                                                              \
    a->eb[i] = a->e[c];                                                                                                                              \
    a->ntb[i] = a->nt[c];                                                                                                                            \
    a->sb[i] = a->s[c];                                                                                                                              \
  } while (0)
    if (K == WALL) {
      double U = VAL(B_U), V = VAL(B_V), W = VAL(B_W);
      int fx = 0;
      const int slip = zi[Z_SLIP] || inv;
      if (slip) {
        const double un = u * nx + v * ny + w * nz - VAL(B_UW);
        U = u - un * nx;
        V = v - un * ny;
        W = w - un * nz;
      }
      if (a->wm) { /* the wall moves with the mesh */
        const double x = a->wm[3 * (size_t)i], y = a->wm[3 * (size_t)i + 1], q = a->wm[3 * (size_t)i + 2];
        if (x != 0 || y != 0 || q != 0) {
          if (slip) {
            const double m = x * nx + y * ny + q * nz;
            U += m * nx;
            V += m * ny;
            W += m * nz;
          } else {
            U += x;
            V += y;
            W += q;
          }
        }
      }
      a->ub[i] = U;
      a->vb[i] = V;
      a->wb[i] = W;
      a->kb[i] = a->k[c];
      a->eb[i] = a->e[c];
      a->ntb[i] = 0;
      if (en && a->txT) {
        a->Tb[i] = a->txT[i];
        a->q[i] = a->txq[i];
        fx = 4;
      } else if (en) {
        const double G = a->gamb[i] * n->cp * g[BG_GD] / S, Tn = a->T[c] + (a->GT ? along_face(a->GT + 3 * (size_t)c, g) : 0);
        if (zi[Z_HEAT] == 1) {
          a->Tb[i] = VAL(B_T);
          fx = 1;
        } else if (zi[Z_HEAT] == 2) {
          const double hh = VAL(B_H), s = G + hh;
          a->Tb[i] = (G * Tn + hh * VAL(B_TINF)) / (s != 0 ? s : 1);
          fx = 1;
        } else {
          const double q = a->q[i] = VAL(B_Q);
          a->Tb[i] = Tn + (G > 0 ? q / G : 0);
        }
      } else a->Tb[i] = a->T[c];
      if (zi[Z_TRACER]) {
        a->sb[i] = VAL(B_S);
        fx |= 2;
      } else a->sb[i] = a->s[c];
      a->pb[i] = PBX;
      fix[i] = (uint8_t)fx;
      continue;
    }
    if (K == SYM || K == OUTF) {
      const double un = K == SYM ? u * nx + v * ny + w * nz : 0;
      a->ub[i] = K == SYM ? u - un * nx : u;
      a->vb[i] = K == SYM ? v - un * ny : v;
      a->wb[i] = K == SYM ? w - un * nz : w;
      a->Tb[i] = a->T[c];
      FROM_CELL_BUT_T;
      a->pb[i] = PBX;
      fix[i] = 0;
      continue;
    }
    const int inflow = K == INLET || K == FAR || a->md[f] < 0;
    double U = a->ub[i], V = a->vb[i], W = a->wb[i], Tin = 0;
    int given = 0;
    if (K == FAR) {
      const double gm = n->gamma, Tf = VAL(B_T), pf = VAL(B_P), cf = sqrt(gm * n->R * Tf), c0 = sqrt(gm * n->R * a->T[c]), un = u * nx + v * ny + w * nz,
                   uf = U * nx + V * ny + W * nz;
      if (uf <= -0.999 * cf) { /* faster than sound coming in: everything is set outside */
        a->pb[i] = pf;
        fix[i] = 255;
      } else if (un >= c0) { /* faster than sound going out: everything comes from inside */
        a->pb[i] = PBX;
        a->ub[i] = u;
        a->vb[i] = v;
        a->wb[i] = w;
        fix[i] = 1;
        a->Tb[i] = a->T[c];
        FROM_CELL_BUT_T;
        continue;
      } else { /* one pressure wave travels each way (Riemann invariants) */
        const double Rp = un + 2 * c0 / (gm - 1), Rm = uf - 2 * cf / (gm - 1), x = 0.5 * (Rp + Rm), cb = dmax(0.2 * cf, 0.25 * (gm - 1) * (Rp - Rm)),
                     Tn = cb * cb / (gm * n->R), k = gm / (gm - 1);
        fix[i] = 2;
        /* in slow air the pressure answers the speed of the last iteration so strongly that each correction would overshoot: it goes part of the way */
        const double gain = n->have != 0 && a->DU ? 0.5 * a->rho[c] * c0 * a->DU[c] * g[BG_GD] / S : 0, part = gain > 0.35 ? 0.35 / gain : 1, was = a->pb[i];
        if (x < 0) {
          a->pb[i] = (pf + n->pop) * spow(Tn / Tf, k) - n->pop;
          if (part < 1) a->pb[i] = was + part * (a->pb[i] - was);
          Tin = Tn;
          given = 1;
          U = a->ub[i] = U + (x - uf) * nx;
          V = a->vb[i] = V + (x - uf) * ny;
          W = a->wb[i] = W + (x - uf) * nz;
        } else {
          a->pb[i] = dmax(a->p[c] + n->pop, 0.02 * n->pop) * spow(Tn / a->T[c], k) - n->pop;
          if (part < 1) a->pb[i] = was + part * (a->pb[i] - was);
          a->ub[i] = u + (x - un) * nx;
          a->vb[i] = v + (x - un) * ny;
          a->wb[i] = w + (x - un) * nz;
          FROM_CELL_BUT_T;
          a->Tb[i] = Tn;
          continue;
        }
      }
    } else if (K == POUT) {
      const int sup = comp && u * nx + v * ny + w * nz > sqrt(n->gamma * n->R * a->T[c]);
      a->pb[i] = sup ? PBX : VAL(B_P);
      fix[i] = sup ? 1 : 2;
      const double m = a->rhob[i] * S, un = a->md[f] / (m != 0 ? m : 1e-300);
      if (a->md[f] < 0) {
        U = un * nx;
        V = un * ny;
        W = un * nz;
        if (a->mf) {
          const double x = a->mf[f] / S;
          U += x * nx;
          V += x * ny;
          W += x * nz;
        }
      } else {
        U = u;
        V = v;
        W = w;
      }
      a->ub[i] = U;
      a->vb[i] = V;
      a->wb[i] = W;
    } else if (K == PIN) {
      const double T0 = VAL(B_T), un = dmax(comp ? -sonic_limit(n->gamma, n->cp, T0) : -1e300, dmin(0, a->md[f] / (a->rhob[i] * S)));
      total_state(n, T0, VAL(B_P), un, a->Tb + i, a->pb + i, a->rhob + i);
      fix[i] = 2;
      U = a->ub[i] = un * nx;
      V = a->vb[i] = un * ny;
      W = a->wb[i] = un * nz;
    } else a->pb[i] = PBX;
    if (inflow) {
      if (given) a->Tb[i] = Tin;
      else if (K != PIN || !comp) a->Tb[i] = VAL(B_T);
      a->sb[i] = VAL(B_S);
      if (n->turb != 0) {
        const double fl = K == POUT || K == PIN ? 0.5 * n->Uref : 0, q2 = dmax(dmax(U * U + V * V + W * W, fl * fl), 1e-12), TI = VAL(B_TI) / 100, mr = VAL(B_MR);
        double nu = a->mub[i] / a->rhob[i];
        if (!(nu > 0)) nu = n->nu0;
        const double k = dmax(1.5 * q2 * TI * TI, 1e-14);
        a->kb[i] = k;
        a->eb[i] = n->sst != 0 ? k / (nu * mr) : CMU * k * k / (nu * mr);
        if (mr != mrWas) ntWas = nu_tilda(mrWas = mr);
        a->ntb[i] = nu * ntWas;
      }
    } else {
      a->Tb[i] = a->T[c];
      FROM_CELL_BUT_T;
    }
#undef VAL
#undef PBX
#undef FROM_CELL_BUT_T
  }
}
static void k_edges(Call *c) {
  EvA a = {.P = (Plan *)c->h, .n = NUMBERS(EvQ, c)};
  int i_ = 0;
  EV_A(KA_LOAD)
  const int nz = (int)a.n.zones;
  if (!a.P->geo || c->len[0] < Z_N * nz || c->len[1] < B_N * nz || c->len[2] < B_N * nz || (a.txT && !a.txq)) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, ev_task, &a);
}

/* ================= density, viscosity and mass flux on the boundary ================= */
#define EE_A(X)                                                                                                                                      \
  X(CB, kind, "bB") X(CB, fix, "bB") X(CD, rho, "dN") X(CD, mu, "dN") X(CD, pb, "dB") X(CD, Tb, "dB") X(CD, ub, "dB") X(CD, vb, "dB") X(CD, wb, "dB") \
  X(CD, mf, "dF?") X(MD, rhob, "dB") X(MD, mub, "dB") X(MD, md, "dF")
#define EE_Q(X) X(comp) X(pop) X(R)
typedef struct {
  EE_Q(KQ_FIELD)
} EeQ;
typedef struct {
  Plan *P;
  EeQ q;
  EE_A(KA_FIELD)
} EeA;
static void ee_task(void *a_, int b, int t) {
  (void)t;
  const EeA *a = a_;
  const Plan *P = a->P;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], i = f - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]], k = a->kind[i];
    const double r = a->rhob[i] = a->q.comp != 0 ? dmax(a->pb[i] + a->q.pop, 0.02 * a->q.pop) / (a->q.R * a->Tb[i]) : a->rho[c];
    a->mub[i] = a->mu[c];
    if (k == INLET || (k == FAR && a->fix[i] == 255)) {
      a->md[f] = r * (a->ub[i] * g[BG_SX] + a->vb[i] * g[BG_SY] + a->wb[i] * g[BG_SZ]);
      if (a->mf) a->md[f] -= r * a->mf[f];
    } else if (k == WALL || k == SYM) a->md[f] = 0;
  }
}
static void k_edgeEnd(Call *c) {
  EeA a = {.P = (Plan *)c->h, .q = NUMBERS(EeQ, c)};
  int i_ = 0;
  EE_A(KA_LOAD)
  par(a.P->nB, ee_task, &a);
}

/* ================= effective viscosity and conductivity at boundary faces, with wall laws ================= */
#define WV_A(X)                                                                                                                                      \
  X(CB, kind, "bB") X(CB, slip, "bB") X(CD, rho, "dN") X(CD, mu, "dN") X(CD, mut, "dN") X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, k, "dN")  \
  X(CD, ub, "dB") X(CD, vb, "dB") X(CD, wb, "dB") X(CD, Ew, "dB?") X(CD, sstT, "d*?") X(MD, utau, "dB") X(MD, yp, "dB")   \
  X(MD, mw, "dB") X(MD, gamb, "dB") X(MD, ys, "dB") X(MD, ws, "dB")
#define WV_Q(X) X(turb) X(inv) X(blend) X(sst) X(kt) X(cp) X(Prt)
typedef struct {
  WV_Q(KQ_FIELD)
} WvQ;
typedef struct {
  Plan *P;
  WvQ q;
  double Pf;
  WV_A(KA_FIELD)
} WvA;
static void wv_task(void *a_, int b, int t) {
  (void)t;
  const WvA *a = a_;
  const Plan *P = a->P;
  const WvQ *q = &a->q;
  const double k0 = q->inv != 0 ? 0 : q->kt / q->cp;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int i = P->hf[h] - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]];
    const double mu = a->mu[c];
    a->ws[i] = 0;
    if (a->kind[i] != WALL) {
      a->mw[i] = mu + a->mut[c];
      a->gamb[i] = k0 + a->mut[c] / q->Prt;
      continue;
    }
    const double S = g[BG_SM] != 0 ? g[BG_SM] : 1e-300, y = S / g[BG_GD], r = a->rho[c], du = a->u[c] - a->ub[i], dv = a->v[c] - a->vb[i], dw = a->w[c] - a->wb[i];
    double mw = mu, kw = k0;
    if (q->turb != 0 && !a->slip[i]) {
      const double nx = g[BG_SX] / S, ny = g[BG_SY] / S, nz = g[BG_SZ] / S, dn = du * nx + dv * ny + dw * nz;
      const double x = du - dn * nx, yy = dv - dn * ny, z = dw - dn * nz, Ut = dmax(sqrt(x * x + yy * yy + z * z), 1e-12), nu = mu / r, Ew = a->Ew ? a->Ew[i] : E_WALL;
      double yp, ut;
      if (q->blend != 0) { /* one curve for the whole wall layer (Spalding) */
        ut = a->utau[i];
        if (!(ut > 0 || ut < 0)) ut = sqrt(nu * Ut / y);
        for (int k = 0; k < 8; k++) {
          const double up = Ut / ut, ku = dmin(KAPPA * up, 50), ex = sexp(ku), F = up - y * ut / nu + (ex - 1 - ku * (1 + ku / 2 * (1 + ku / 3))) / Ew,
                       dF = -up / ut - y / nu - KAPPA * up / ut * (ex - 1 - ku - ku * ku / 2) / Ew, m = dmax(ut - F / dF, ut * 0.3);
          const int done = fabs(m - ut) < 1e-6 * ut;
          ut = m;
          if (done) break;
        }
        mw = dmax(mu, r * ut * ut * y / Ut);
        yp = y * ut / nu;
        if (yp > 1) {
          const double up = Ut / ut, ku = dmin(KAPPA * up, 50);
          a->ws[i] = dmax(2 / (1 + yp / (up * (1 + KAPPA * (sexp(ku) - 1 - ku - ku * ku / 2) / Ew))) - 1, 0);
        }
      } else if (a->sstT) { /* the SST model's own near-wall solution; velocity scale from the speed, or from k where that is larger */
        const double *A = a->sstT, uu = sst_y(A, Ut * y / nu) * nu / y, uk = CMU14 * sqrt(dmax(a->k[c], 0)), us = dmax(uu, uk), ys = y * us / nu, Pr = mu * q->cp / q->kt,
                     z4 = Pr * ys * (Pr * ys) * (Pr * ys) * (Pr * ys), qq = 0.01 * z4 / (1 + 5 * Pr * Pr * Pr * ys), U = sst_u(A, ys);
        mw = mu * ys / U;
        ut = sqrt(mw * Ut / y / r);
        a->ys[i] = ys;
        if (uu >= uk) a->ws[i] = dmax(2 / (1 + slog(sst_u(A, 1.05 * ys) / U) / 0.04879016416943205 /* log 1.05 */) - 1, 0);
        a->utau[i] = ut;
        a->yp[i] = y * ut / nu;
        a->mw[i] = mw;
        /* heat: Kader's smooth temperature law */
        const double cb = 3.85 * spow(Pr, 1.0 / 3) - 1.3, tp = Pr * ys * sexp(-qq) + (qq > 1e-3 ? (2.12 * slog(1 + ys) + cb * cb + 2.12 * slog(Pr)) * sexp(-1 / qq) : 0);
        a->gamb[i] = q->inv != 0 ? 0 : mu * ys / dmax(tp, 1e-12);
        continue;
      } else {
        const double us = CMU14 * sqrt(dmax(a->k[c], 0));
        yp = y * us / nu;
        if (q->sst == 0) yp = dmax(yp, 11.225);
        if (yp > 11.225) mw = mu * yp * KAPPA / slog(Ew * yp);
        ut = sqrt(mw * Ut / y / r);
        if (yp <= 11.225 || q->sst != 0) {
          const double yv = y * ut / nu;
          if (yv < 11.225) yp = yv;
        }
      }
      a->utau[i] = ut;
      a->yp[i] = yp;
      if (yp > 11.225) {
        const double Pr = mu * q->cp / q->kt, R = Pr / q->Prt, r4 = sqrt(R), Pf = 9.24 * (r4 * sqrt(r4) - 1) * (1 + 0.28 * sexp(-0.007 * Pr / q->Prt));
        kw = dmax(kw, mu * yp / (q->Prt * (slog(Ew * yp) / KAPPA + Pf)));
      }
    } else {
      a->utau[i] = sqrt(mu * sqrt(du * du + dv * dv + dw * dw) / y / r);
      a->yp[i] = y * a->utau[i] * r / mu;
      if (a->slip[i] || q->inv != 0) mw = 0;
    }
    a->mw[i] = mw;
    a->gamb[i] = kw;
  }
}
static void k_wallVisc(Call *c) {
  WvA a = {.P = (Plan *)c->h, .q = NUMBERS(WvQ, c)};
  int i_ = 0;
  WV_A(KA_LOAD)
  if (!a.P->geo || (a.sstT && c->len[13] < 3 * SST_N)) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, wv_task, &a);
}

/* ================= boundary velocities that follow the cell, between full passes ================= */
#define WU_A(X)                                                                                                                                      \
  X(CB, kind, "bB") X(CB, slip, "bB") X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, md, "dF") X(CD, rhob, "dB") X(CD, wm, "d*?") X(CD, mf, "dF?") \
  X(MD, ub, "dB") X(MD, vb, "dB") X(MD, wb, "dB")
#define WU_Q(X) X(inv)
typedef struct {
  WU_Q(KQ_FIELD)
} WuQ;
typedef struct {
  Plan *P;
  WuQ q;
  WU_A(KA_FIELD)
} WuA;
static void wu_task(void *a_, int b, int t) {
  (void)t;
  const WuA *a = a_;
  const Plan *P = a->P;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int f = P->hf[h], i = f - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]], k = a->kind[i];
    const double S = g[BG_SM] != 0 ? g[BG_SM] : 1e-300, u = a->u[c], v = a->v[c], w = a->w[c];
    if (k == SYM || (k == WALL && (a->slip[i] || a->q.inv != 0))) {
      const double nx = g[BG_SX] / S, ny = g[BG_SY] / S, nz = g[BG_SZ] / S, un = u * nx + v * ny + w * nz;
      double U = u - un * nx, V = v - un * ny, W = w - un * nz;
      if (a->wm && k == WALL) {
        const double *m = a->wm + 3 * (size_t)i, x = m[0] * nx + m[1] * ny + m[2] * nz;
        U += x * nx;
        V += x * ny;
        W += x * nz;
      }
      a->ub[i] = U;
      a->vb[i] = V;
      a->wb[i] = W;
    } else if (k == POUT || k == OUTF) {
      if (a->md[f] >= 0) {
        a->ub[i] = u;
        a->vb[i] = v;
        a->wb[i] = w;
      } else {
        double un = a->md[f] / (a->rhob[i] * S);
        if (a->mf) un += a->mf[f] / S;
        a->ub[i] = un * g[BG_SX] / S;
        a->vb[i] = un * g[BG_SY] / S;
        a->wb[i] = un * g[BG_SZ] / S;
      }
    }
  }
}
static void k_edgeFollow(Call *c) {
  WuA a = {.P = (Plan *)c->h, .q = NUMBERS(WuQ, c)};
  int i_ = 0;
  WU_A(KA_LOAD)
  par(a.P->nB, wu_task, &a);
}
