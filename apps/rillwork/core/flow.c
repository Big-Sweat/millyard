/* Momentum, face flux, pressure correction and scalar transport: the loops of iterate(), flux(), pcorr() and scalar() in solver.js.
   Expressions are kept in the order of the JavaScript, so that results agree to the last digit wherever only + - * / and square roots occur. */
#include "core.h"
enum { WALL = 0, INLET = 1, POUT = 2, SYM = 3, PIN = 4, OUTF = 5, FAR = 6 };
INL double part_sum(const Plan *P, int k) {
  double s = 0;
  for (int b = 0; b < P->nB; b++) s += P->part[8 * b + k];
  return s;
}
INL double part_max(const Plan *P, int k, double s) {
  for (int b = 0; b < P->nB; b++) s = dmax(P->part[8 * b + k], s);
  return s;
}
#define RANGE(P, b, i0, i1) const int i0 = LO((P)->n, b, (P)->nB), i1 = LO((P)->n, (b) + 1, (P)->nB)

/* ================= momentum: faces, boundary, pressure force and cell terms ================= */
#define MOM_A(X)                                                                                                                                     \
  X(CD, md, "dF") X(CD, muf, "dI?") X(CD, mu, "dN") X(CD, mut, "dN") X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, Gu, "d3") X(CD, Gv, "d3")   \
  X(CD, Gw, "d3") X(CD, p, "dN") X(CD, pb, "dB") X(CD, Gp, "d3") X(CD, V, "dN") X(CD, pV, "dN") X(MD, a, "dZ") X(MD, d, "dN") X(MD, bu, "dN")       \
  X(MD, bv, "dN") X(MD, bw, "dN") X(MD, Gpm, "d3") X(MD, thr, "dN") X(CI, pO, "iI") X(CI, pN, "iI") X(CB, kind, "bB") X(CD, mw, "dB") X(CD, ws, "dB") \
  X(CD, ub, "dB") X(CD, vb, "dB") X(CD, wb, "dB") X(CD, rho, "dN") X(CD, T, "dN") X(CD, cy, "dN") X(CI, cz, "iN") X(CD, zt, "d*?")                  \
  X(CD, m1, "dN?") X(CD, m2, "dN?") X(CD, o1rho, "dN?") X(CD, o1u, "dN?") X(CD, o1v, "dN?") X(CD, o1w, "dN?") X(CD, o2rho, "dN?")                   \
  X(CD, o2u, "dN?") X(CD, o2v, "dN?") X(CD, o2w, "dN?")
#define MOM_Q(X) X(ho) X(full) X(comp) X(plain) X(press) X(local) X(grav) X(gx) X(gy) X(gz) X(bous) X(rb) X(Tref) X(rhoOp) X(t0) X(t1) X(t2) X(ale) X(turn)
typedef struct {
  MOM_Q(KQ_FIELD)
} MomQ;
typedef struct {
  Plan *P;
  MomQ q;
  MOM_A(KA_FIELD)
} MomA;
INL void mom_block(const MomA *a, int b, int t, const int two, const int ho, const int full, const int comp) {
  const Plan *P = a->P;
  const int r0 = P->A.bs[b], n = P->A.bs[b + 1] - r0, *RESTRICT ord = P->ord + r0, axi = P->axi, plain = a->q.plain != 0, press = a->q.press != 0;
  vd *RESTRICT B = scratch(t, sizeof(vd) * 3 * (size_t)(n + 1)), *RESTRICT F = B + n + 1, *RESTRICT C = F + n + 1;
  memset(B, 0, sizeof(vd) * 3 * (size_t)(n + 1));
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    const uint16_t *lP = P->lP + k, *lN = P->lN + k;
    const vd zero = sp(0), md = ga(a->md, f), wP = ld(P->fw + k), wN = 1 - wP, gD = ld(P->gD + k);
    const vd rPx = ld(P->rPx + k), rPy = ld(P->rPy + k), rPz = two ? zero : ld(P->rPz + k), rNx = ld(P->rNx + k), rNy = ld(P->rNy + k),
             rNz = two ? zero : ld(P->rNz + k), Sx = ld(P->Sx + k), Sy = ld(P->Sy + k), Sz = two ? zero : ld(P->Sz + k);
    const vd mu = a->muf ? ga(a->muf, f) : wP * (ga(a->mu, iP) + ga(a->mut, iP)) + wN * (ga(a->mu, iN) + ga(a->mut, iN));
    const vd D = mu * gD, aO = D + vmax(-md, zero), aN = D + vmax(md, zero);
    for (int i = 0; i < 4; i++) {
      if (lP[i] < n) a->a[a->pO[f[i]]] = -aO[i];
      if (lN[i] < n) a->a[a->pN[f[i]]] = -aN[i];
    }
    const vd tx = Sx - gD * (rPx - rNx), ty = Sy - gD * (rPy - rNy), tz = two ? zero : Sz - gD * (rPz - rNz);
    vd Pux, Puy, Puz, Pvx, Pvy, Pvz, Pwx = zero, Pwy = zero, Pwz = zero, Nux, Nuy, Nuz, Nvx, Nvy, Nvz, Nwx = zero, Nwy = zero, Nwz = zero;
    ga3(a->Gu, iP, &Pux, &Puy, &Puz);
    ga3(a->Gu, iN, &Nux, &Nuy, &Nuz);
    ga3(a->Gv, iP, &Pvx, &Pvy, &Pvz);
    ga3(a->Gv, iN, &Nvx, &Nvy, &Nvz);
    if (!two) {
      ga3(a->Gw, iP, &Pwx, &Pwy, &Pwz);
      ga3(a->Gw, iN, &Nwx, &Nwy, &Nwz);
    }
    const vd ux = wP * Pux + wN * Nux, uy = wP * Puy + wN * Nuy, vx = wP * Pvx + wN * Nvx, vy = wP * Pvy + wN * Nvy;
    vd uz = zero, vz = zero, wx = zero, wy = zero, wz = zero, x, y, z = zero;
    if (two) {
      x = mu * (ux * tx + uy * ty);
      y = mu * (vx * tx + vy * ty);
    } else {
      uz = wP * Puz + wN * Nuz;
      vz = wP * Pvz + wN * Nvz;
      wx = wP * Pwx + wN * Nwx;
      wy = wP * Pwy + wN * Nwy;
      wz = wP * Pwz + wN * Nwz;
      x = mu * (ux * tx + uy * ty + uz * tz);
      y = mu * (vx * tx + vy * ty + vz * tz);
      z = mu * (wx * tx + wy * ty + wz * tz);
    }
    const vd uP = ga(a->u, iP), uN = ga(a->u, iN), vP = ga(a->v, iP), vN = ga(a->v, iN), wwP = two ? zero : ga(a->w, iP), wwN = two ? zero : ga(a->w, iN);
    if (full) {
      vd dv = zero;
      if (comp) {
        dv = ux + vy + wz;
        if (axi) {
          /* height of the face above the axis: from its owner's centre */
          vd e = zero;
          for (int i = 0; i < 4; i++) {
            const double fy = a->cy[iP[i]] + rPy[i];
            if (fy > 0) e[i] = (wP[i] * vP[i] + wN[i] * vN[i]) / fy;
          }
          dv = dv + e;
        }
        dv = (2.0 / 3) * dv;
      }
      if (two) {
        x += mu * (ux * Sx + vx * Sy - dv * Sx);
        y += mu * (uy * Sx + vy * Sy - dv * Sy);
      } else {
        x += mu * (ux * Sx + vx * Sy + wx * Sz - dv * Sx);
        y += mu * (uy * Sx + vy * Sy + wy * Sz - dv * Sy);
        z += mu * (uz * Sx + vz * Sy + wz * Sz - dv * Sz);
      }
    }
    if (ho) {
      const vl fwd = md >= 0;
      vd hx, hy, hz = zero;
      if (two) {
        hx = sel(fwd, Pux * rPx + Puy * rPy, Nux * rNx + Nuy * rNy);
        hy = sel(fwd, Pvx * rPx + Pvy * rPy, Nvx * rNx + Nvy * rNy);
      } else {
        hx = sel(fwd, Pux * rPx + Puy * rPy + Puz * rPz, Nux * rNx + Nuy * rNy + Nuz * rNz);
        hy = sel(fwd, Pvx * rPx + Pvy * rPy + Pvz * rPz, Nvx * rNx + Nvy * rNy + Nvz * rNz);
        hz = sel(fwd, Pwx * rPx + Pwy * rPy + Pwz * rPz, Nwx * rNx + Nwy * rNy + Nwz * rNz);
      }
      if (ho == 2) {
        const double c = 0.9;
        hx = c * (wP * uP + wN * uN - sel(fwd, uP, uN)) + (1 - c) * hx;
        hy = c * (wP * vP + wN * vN - sel(fwd, vP, vN)) + (1 - c) * hy;
        if (!two) hz = c * (wP * wwP + wN * wwN - sel(fwd, wwP, wwN)) + (1 - c) * hz;
      }
      x -= md * hx;
      y -= md * hy;
      z -= md * hz;
    }
    scatter(B, lP, x, y, z, aO);
    scatter(B, lN, -x, -y, -z, aN);
    scatter(C, lP, aO * uN, aO * vN, aO * wwN, aO);
    scatter(C, lN, aN * uP, aN * vP, aN * wwP, aN);
    /* pressure force and flow through the cell */
    vd fx = zero, fy = zero, fz = zero;
    const vd th = 0.5 * vabs(md);
    if (press) {
      const vd pP = ga(a->p, iP), pN = ga(a->p, iN);
      vd q;
      if (plain) q = wP * pP + wN * pN;
      else {
        vd Px, Py, Pz, Nx, Ny, Nz;
        ga3(a->Gp, iP, &Px, &Py, &Pz);
        ga3(a->Gp, iN, &Nx, &Ny, &Nz);
        if (two) q = 0.5 * (pP + Px * rPx + Py * rPy + pN + Nx * rNx + Ny * rNy);
        else q = 0.5 * (pP + Px * rPx + Py * rPy + Pz * rPz + pN + Nx * rNx + Ny * rNy + Nz * rNz);
      }
      fx = q * Sx;
      fy = q * (axi ? ld(P->pSy + k) : Sy);
      fz = q * Sz;
    }
    scatter(F, lP, fx, fy, fz, th);
    scatter(F, lN, -fx, -fy, -fz, th);
  }
  double U2 = 0;
  for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
    const double *g = P->bgeo + (size_t)BG_N * h;
    const int l = P->hl[h], c = ord[l], i = P->hf[h] - P->o.nInt, k = a->kind[i];
    const double md = a->md[P->hf[h]], S = g[BG_SM] != 0 ? g[BG_SM] : 1e-300, nx = g[BG_SX] / S, ny = g[BG_SY] / S, nz = g[BG_SZ] / S, D = a->mw[i] * g[BG_GD];
    const double Ub = a->ub[i], Vb = a->vb[i], Wb = a->wb[i], u = a->u[c], v = a->v[c], w = a->w[c];
    U2 = dmax(Ub * Ub + Vb * Vb + Wb * Wb, U2);
    if (k == WALL || k == SYM) {
      if (!(k == WALL && a->mw[i] == 0)) {
        const double U = k == WALL ? Ub : 0, Y = k == WALL ? Vb : 0, Z = k == WALL ? Wb : 0, un = (u - U) * nx + (v - Y) * ny + (w - Z) * nz;
        if (k == WALL) { /* wall shear grows faster than the speed under a wall law: follow its slope */
          const double E = D * a->ws[i];
          B[l] += (vd){D * (U + un * nx) + E * u, D * (Y + un * ny) + E * v, D * (Z + un * nz) + E * w, D + E};
        }
        else B[l] += (vd){D * (u - un * nx), D * (v - un * ny), D * (w - un * nz), D};
      }
    } else {
      const double q = (k == INLET || k == FAR ? D : 0) + dmax(-md, 0);
      B[l] += (vd){q * Ub, q * Vb, q * Wb, q};
      if (a->muf) { /* strongly varying viscosity: the transposed part of the stress on open boundaries too */
        const vd Gu = g3(a->Gu, c), Gv = g3(a->Gv, c), Gw = g3(a->Gw, c);
        const double m = a->mw[i];
        B[l] += (vd){m * (Gu[0] * g[BG_SX] + Gv[0] * g[BG_SY] + Gw[0] * g[BG_SZ]), m * (Gu[1] * g[BG_SX] + Gv[1] * g[BG_SY] + Gw[1] * g[BG_SZ]),
                     m * (Gu[2] * g[BG_SX] + Gv[2] * g[BG_SY] + Gw[2] * g[BG_SZ]), 0};
      }
    }
    if (press) {
      const double q = a->pb[i];
      F[l] += (vd){q * g[BG_SX], q * (axi ? g[BG_PY] : g[BG_SY]), q * g[BG_SZ], 0};
    }
    F[l] += (vd){0, 0, 0, 0.5 * fabs(md)};
  }
  const MomQ *q = &a->q;
  const int zoned = a->zt != 0, ale = q->ale != 0 && q->t0 != 0, tr = !ale && q->t0 != 0;
  double *carry = P->carry;
  for (int i = 0; i < n; i++) {
    const int c = ord[i];
    const double V = a->V[c], u = a->u[c], v = a->v[c], w = a->w[c];
    vd e = B[i];
    if (press) {
      vd f = F[i];
      if (axi) f[1] *= V / a->pV[c];
      const double iV = 1 / V;
      a->Gpm[3 * (size_t)c] = f[0] * iV;
      a->Gpm[3 * (size_t)c + 1] = f[1] * iV;
      a->Gpm[3 * (size_t)c + 2] = f[2] * iV;
      f[3] = 0;
      e -= f;
    }
    if (q->grav != 0) {
      const double r = (q->bous != 0 ? q->rb * (a->T[c] - q->Tref) : a->rho[c] - q->rhoOp) * V;
      e += (vd){r * q->gx, r * q->gy, r * q->gz, 0};
    }
    if (axi) {
      const double m = a->mu[c] + a->mut[c], y = a->cy[c], h = (full ? 2 : 1) * m * V / (y * y);
      e[3] += h;
      e[0] += h * u;
      if (comp) e[1] += 2.0 / 3 * m * V * (a->Gu[3 * (size_t)c] + a->Gv[3 * (size_t)c + 1] + v / y) / y;
    }
    if (zoned) { /* per cell zone: permeability term, inertial term, constant forces x, y, z */
      const double *z = a->zt + 5 * (size_t)a->cz[c];
      if (z[0] != 0 || z[1] != 0) e[3] += V * (a->mu[c] * z[0] + 0.5 * a->rho[c] * z[1] * sqrt(u * u + v * v + w * w));
      if (z[2] != 0) e[0] += V * z[2];
      if (z[3] != 0) e[1] += V * z[3];
      if (z[4] != 0) e[2] += V * z[4];
    }
    if (ale || tr) {
      const double r1 = ale ? q->t1 * a->m1[c] : q->t1 * a->o1rho[c] * V, r2 = ale ? q->t2 * a->m2[c] : q->t2 * a->o2rho[c] * V;
      e += (vd){r1 * a->o1u[c] + r2 * a->o2u[c], r1 * a->o1v[c] + r2 * a->o2v[c], r1 * a->o1w[c] + r2 * a->o2w[c], r1 + r2};
    }
    a->bu[c] = e[0];
    a->bv[c] = e[1];
    a->bw[c] = e[2];
    a->d[c] = e[3];
    double thr = q->local != 0 ? F[i][3] : 0;
    if (q->local != 0 && q->turn != 0) { /* a share of the mass per eddy turnover (one over the strain rate) */
      const double *gu = a->Gu + 3 * (size_t)c, *gv = a->Gv + 3 * (size_t)c, *gw = a->Gw + 3 * (size_t)c;
      const double p1 = gu[1] + gv[0], p2 = gu[2] + gw[0], p3 = gv[2] + gw[1];
      double s = 2 * (gu[0] * gu[0] + gv[1] * gv[1] + gw[2] * gw[2]) + p1 * p1 + p2 * p2 + p3 * p3;
      if (axi) s += 2 * (v / a->cy[c] * (v / a->cy[c]));
      thr += q->turn * a->rho[c] * sqrt(s) * V;
    }
    a->thr[c] = thr;
    st(carry + 4 * (size_t)c, C[i]);
    U2 = dmax(u * u + v * v + w * w, U2);
  }
  P->part[8 * b] = U2;
}
#define MOM_DO(two, ho, full, comp) mom_block(a, b, t, two, ho, full, comp)
static void mom_task(void *a_, int b, int t) {
  const MomA *a = a_;
  const int two = a->P->two, ho = (int)a->q.ho, full = a->q.full != 0, comp = a->q.comp != 0;
  if (comp) {
    if (two) MOM_DO(1, ho, 1, 1);
    else MOM_DO(0, ho, 1, 1);
  } else if (ho == 1) {
    if (two) {
      if (full) MOM_DO(1, 1, 1, 0);
      else MOM_DO(1, 1, 0, 0);
    } else if (full) MOM_DO(0, 1, 1, 0);
    else MOM_DO(0, 1, 0, 0);
  } else if (two) MOM_DO(1, ho, full, 0);
  else MOM_DO(0, ho, full, 0);
}
/* -> largest squared speed in cells and on boundaries */
static void k_mom(Call *c) {
  MomA a = {.P = (Plan *)c->h, .q = NUMBERS(MomQ, c)};
  int i_ = 0;
  MOM_A(KA_LOAD)
  if (!a.P->geo || (a.q.t0 != 0 && (!a.o1u || !a.o2u || (a.q.ale != 0 ? !a.m1 : !a.o1rho)))) {
    c->err = "not ready";
    return;
  }
  if (!a.P->carry) {
    a.P->carry = alloc64(sizeof(double) * 4 * (size_t)a.P->n);
    a.P->o.bytes += sizeof(double) * 4 * (size_t)a.P->n;
  }
  par(a.P->nB, mom_task, &a);
  c->q[0] = part_max(a.P, 0, 1e-30);
}

/* ================= momentum: hold, residuals, relaxation; every row by itself ================= */
#define END_A(X)                                                                                                                                     \
  X(MD, d, "dN") X(MD, bu, "dN") X(MD, bv, "dN") X(MD, bw, "dN") X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, rho, "dN") X(CD, half, "dN")   \
  X(CD, thr, "dN") X(CD, V, "dN") X(MD, RX, "dN") X(MD, DU, "dN") X(MD, DC, "dN")
#define END_Q(X) X(Uref) X(al) X(con) X(local) X(pace) X(floor)
typedef struct {
  END_Q(KQ_FIELD)
} EndQ;
typedef struct {
  Plan *P;
  EndQ q;
  END_A(KA_FIELD)
} EndA;
INL vd hold_of(vd thr, vd d, double h, double pace, double fl, int local) {
  return local ? vmin(sp(h), vmax(sp(pace * h) * thr / d, sp(fl))) : sp(h);
}
static void end_task(void *a_, int b, int t) {
  (void)t;
  const EndA *a = a_;
  const Plan *P = a->P;
  const double Uref = a->q.Uref, h = 1 / a->q.al - 1;
  const int con = a->q.con != 0, local = a->q.local != 0;
  RANGE(P, b, i0, i1);
  vd X = sp(0), Y = sp(0), Z = sp(0), S = sp(0);
  double buf[14][4];
  for (int i = i0; i < i1; i += 4) {
    const int m = imin(4, i1 - i);
    double *p[14] = {a->d + i, a->bu + i, a->bv + i, a->bw + i, (double *)a->u + i, (double *)a->v + i, (double *)a->w + i, (double *)a->rho + i, (double *)a->half + i,
                     (double *)a->thr + i, (double *)a->V + i, a->RX + i, a->DU + i, a->DC + i};
    if (m < 4) /* the last few rows go through a small buffer, filled up with a harmless one */
      for (int q = 0; q < 14; q++) {
        for (int k = 0; k < 4; k++) buf[q][k] = k < m ? p[q][k] : q ? 0 : 1;
        p[q] = buf[q];
      }
    vd d = ld(p[0]), bu = ld(p[1]), bv = ld(p[2]), bw = ld(p[3]);
    const vd u = ld(p[4]), v = ld(p[5]), w = ld(p[6]);
    vd c[4];
    for (int k = 0; k < 4; k++) c[k] = k < m ? ld(P->carry + 4 * (size_t)(i + k)) : sp(0);
    tr4(c, c + 1, c + 2, c + 3);
    /* a cell that almost nothing flows through is held to its last value a little */
    const vd e = 0.02 * ld(p[7]) * Uref * ld(p[8]) - d, on = sel(e > 0, e, sp(0));
    d += on;
    bu += on * u;
    bv += on * v;
    bw += on * w;
    X += vabs(bu - d * u + c[0]);
    Y += vabs(bv - d * v + c[1]);
    Z += vabs(bw - d * w + c[2]);
    vd s = d * vmax(vsqrt(u * u + v * v + w * w), sp(0.02 * Uref));
    if (m < 4)
      for (int k = m; k < 4; k++) s[k] = 0;
    S += s;
    const vd x = d * hold_of(ld(p[9]), d, h, a->q.pace, a->q.floor, local), D = d + x, V = ld(p[10]), nbs = con ? c[3] : sp(0);
    st(p[0], D);
    st(p[1], bu + x * u);
    st(p[2], bv + x * v);
    st(p[3], bw + x * w);
    st(p[11], x / D);
    st(p[12], V / D);
    st(p[13], V / vmax(D - nbs, local && con ? vmin(x, 0.08 * D) : 0.08 * D));
    if (m < 4) {
      double *q[14] = {a->d + i, a->bu + i, a->bv + i, a->bw + i, 0, 0, 0, 0, 0, 0, 0, a->RX + i, a->DU + i, a->DC + i};
      for (int j = 0; j < 14; j++)
        if (q[j])
          for (int k = 0; k < m; k++) q[j][k] = buf[j][k];
    }
  }
  double *o = P->part + 8 * b;
  o[0] = X[0] + X[1] + X[2] + X[3];
  o[1] = Y[0] + Y[1] + Y[2] + Y[3];
  o[2] = Z[0] + Z[1] + Z[2] + Z[3];
  o[3] = S[0] + S[1] + S[2] + S[3];
}
/* -> residuals of u, v, w */
static void k_momEnd(Call *c) {
  EndA a = {.P = (Plan *)c->h, .q = NUMBERS(EndQ, c)};
  int i_ = 0;
  END_A(KA_LOAD)
  if (!a.P->carry) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, end_task, &a);
  const double s = dmax(part_sum(a.P, 3), 1e-30);
  for (int k = 0; k < 3; k++) c->q[k] = part_sum(a.P, k) / s;
}

/* ================= face mass flux with Rhie-Chow smoothing ================= */
#define FLUX_A(X)                                                                                                                                    \
  X(CD, u, "dN") X(CD, v, "dN") X(CD, w, "dN") X(CD, p, "dN") X(CD, rho, "dN") X(CD, DU, "dN") X(CD, RX, "dN?") X(CD, Gu, "d3?") X(CD, Gv, "d3?")   \
  X(CD, Gw, "d3?") X(CD, Gpm, "d3?") X(CD, Grho, "d3?") X(MD, md, "dF") X(MD, rf, "dF") X(MD, uf, "dF") X(MD, ubar, "dF") X(CD, o1rho, "dN?")       \
  X(CD, o1uf, "dF?") X(CD, o1ubar, "dF?") X(CD, o2rho, "dN?") X(CD, o2uf, "dF?") X(CD, o2ubar, "dF?") X(CD, mf, "dF?") X(CD, rc1, "dI?")            \
  X(CD, rc2, "dI?") X(CD, Sm, "dF") X(CD, rhob, "dB") X(CD, pb, "dB") X(CB, kind, "bB") X(CB, fix, "bB")
#define FLUX_Q(X) X(init) X(have) X(keep) X(t0) X(t1) X(t2) X(comp) X(bnd)
typedef struct {
  FLUX_Q(KQ_FIELD)
} FluxQ;
typedef struct {
  Plan *P;
  FluxQ q;
  FLUX_A(KA_FIELD)
} FluxA;
/* interpolated face volume flux, with the correction for faces whose centre is off the line between the cells */
INL vd face_u(const Plan *P, int k, CD u, CD v, CD w, CD Gu, CD Gv, CD Gw, const int two, const int skew) {
  const int *iP = P->fP + k, *iN = P->fN + k;
  const vd a = ld(P->fw + k), b = 1 - a;
  vd x = a * ga(u, iP) + b * ga(u, iN), y = a * ga(v, iP) + b * ga(v, iN), z = two ? sp(0) : a * ga(w, iP) + b * ga(w, iN);
  if (skew) {
    const vd X = ld(P->skx + k), Y = ld(P->sky + k), Z = two ? sp(0) : ld(P->skz + k);
    vd p0, p1, p2, q0, q1, q2;
    ga3(Gu, iP, &p0, &p1, &p2);
    ga3(Gu, iN, &q0, &q1, &q2);
    x += two ? (a * p0 + b * q0) * X + (a * p1 + b * q1) * Y : (a * p0 + b * q0) * X + (a * p1 + b * q1) * Y + (a * p2 + b * q2) * Z;
    ga3(Gv, iP, &p0, &p1, &p2);
    ga3(Gv, iN, &q0, &q1, &q2);
    y += two ? (a * p0 + b * q0) * X + (a * p1 + b * q1) * Y : (a * p0 + b * q0) * X + (a * p1 + b * q1) * Y + (a * p2 + b * q2) * Z;
    if (!two) {
      ga3(Gw, iP, &p0, &p1, &p2);
      ga3(Gw, iN, &q0, &q1, &q2);
      z += (a * p0 + b * q0) * X + (a * p1 + b * q1) * Y + (a * p2 + b * q2) * Z;
    }
  }
  return two ? x * ld(P->Sx + k) + y * ld(P->Sy + k) : x * ld(P->Sx + k) + y * ld(P->Sy + k) + z * ld(P->Sz + k);
}
INL void flux_block(const FluxA *a, int b, const int two, const int skew, const int comp) {
  const Plan *P = a->P;
  const FluxQ *q = &a->q;
  const int init = q->init != 0, rc = !init && a->Gpm, have = q->have != 0, ale = a->mf != 0, old = q->t0 != 0 && a->o1uf, two2 = q->t2 != 0;
  for (int k = P->fs[b]; k < P->fs[b + 1]; k += 4) {
    const int *iP = P->fP + k, *iN = P->fN + k, *f = P->ff + k;
    const vd fw = ld(P->fw + k), fn = 1 - fw;
    vd U = face_u(P, k, a->u, a->v, a->w, a->Gu, a->Gv, a->Gw, two, skew && !init);
    if (rc) {
      const vd DP = ga(a->DU, iP), DN = ga(a->DU, iN), D = fw * DP + fn * DN;
      vd p0, p1, p2, q0, q1, q2;
      ga3(a->Gpm, iP, &p0, &p1, &p2);
      ga3(a->Gpm, iN, &q0, &q1, &q2);
      const vd dx = ld(P->rPx + k) - ld(P->rNx + k), dy = ld(P->rPy + k) - ld(P->rNy + k);
      vd s = (fw * p0 + fn * q0) * dx + (fw * p1 + fn * q1) * dy;
      if (!two) s += (fw * p2 + fn * q2) * (ld(P->rPz + k) - ld(P->rNz + k));
      U -= D * ld(P->gD + k) * (ga(a->p, iN) - ga(a->p, iP) - s);
      if (have) {
        U += (a->RX ? fw * ga(a->RX, iP) + fn * ga(a->RX, iN) : sp(q->keep)) * (ga(a->uf, f) - ga(a->ubar, f));
        if (ale) {
          if (q->t0 != 0)
            U += 0.5 * (ga(a->rho, iP) * DP + ga(a->rho, iN) * DN) * (q->t1 * ga(a->rc1, f) + q->t2 * ga(a->rc2, f)) * ga(a->Sm, f);
        } else if (old) {
          U += 0.5 * (ga(a->o1rho, iP) * DP + ga(a->o1rho, iN) * DN) * q->t1 * (ga(a->o1uf, f) - ga(a->o1ubar, f));
          if (two2) U += 0.5 * (ga(a->o2rho, iP) * DP + ga(a->o2rho, iN) * DN) * q->t2 * (ga(a->o2uf, f) - ga(a->o2ubar, f));
        }
      }
    }
    if (ale) U -= ga(a->mf, f);
    vd r;
    if (comp) {
      const vl fwd = U >= 0;
      int up[4];
      for (int i = 0; i < 4; i++) up[i] = fwd[i] ? iP[i] : iN[i];
      vd g0, g1, g2;
      ga3(a->Grho, up, &g0, &g1, &g2);
      const vd rc_ = ga(a->rho, up);
      r = vmax(0.1 * rc_, rc_ + g0 * sel(fwd, ld(P->rPx + k), ld(P->rNx + k)) + g1 * sel(fwd, ld(P->rPy + k), ld(P->rNy + k)) +
                              g2 * sel(fwd, ld(P->rPz + k), ld(P->rNz + k)));
    } else r = fw * ga(a->rho, iP) + fn * ga(a->rho, iN);
    const vd m = r * U;
    for (int i = 0; i < 4; i++)
      if (P->own[k + i]) {
        a->rf[f[i]] = r[i];
        a->md[f[i]] = m[i];
        if (init) a->uf[f[i]] = a->ubar[f[i]] = U[i];
      }
  }
}
/* what a boundary face keeps from the last iteration and the old time levels */
INL double keep_u(const FluxA *a, int f, int c) {
  const FluxQ *q = &a->q;
  if (q->have == 0) return 0;
  double U = (a->RX ? a->RX[c] : q->keep) * (a->uf[f] - a->ubar[f]);
  if (q->t0 != 0 && a->o1uf && !a->mf) {
    U += a->DU[c] * q->t1 * a->o1rho[c] * (a->o1uf[f] - a->o1ubar[f]);
    if (q->t2 != 0) U += a->DU[c] * q->t2 * a->o2rho[c] * (a->o2uf[f] - a->o2ubar[f]);
  }
  return U;
}
static void flux_task(void *a_, int b, int t) {
  (void)t;
  const FluxA *a = a_;
  const Plan *P = a->P;
  const int two = P->two, skew = P->skew && a->Gu && a->Gv, comp = a->q.comp != 0, init = a->q.init != 0;
  if (comp) flux_block(a, b, two, skew, 1);
  else if (two) {
    if (skew) flux_block(a, b, 1, 1, 0);
    else flux_block(a, b, 1, 0, 0);
  } else if (skew) flux_block(a, b, 0, 1, 0);
  else flux_block(a, b, 0, 0, 0);
  double inn = 0, out = 0;
  if (a->q.bnd != 0)
    for (int h = P->hs[b]; h < P->hs[b + 1]; h++) {
      const double *g = P->bgeo + (size_t)BG_N * h;
      const int f = P->hf[h], i = f - P->o.nInt, c = P->ord[P->A.bs[b] + P->hl[h]], k = a->kind[i];
      a->rf[f] = a->rhob[i];
      if (k == POUT || k == PIN || (k == FAR && a->fix[i] != 255)) {
        double U = a->u[c] * g[BG_SX] + a->v[c] * g[BG_SY] + a->w[c] * g[BG_SZ];
        if (!init && a->Gpm && a->fix[i] == 2) {
          const double *G = a->Gpm + 3 * (size_t)c;
          U -= a->DU[c] * g[BG_GD] * (a->pb[i] - a->p[c] - (G[0] * g[BG_RX] + G[1] * g[BG_RY] + G[2] * g[BG_RZ]));
        }
        if (!init) U += keep_u(a, f, c);
        else a->uf[f] = a->ubar[f] = U;
        if (a->mf) U -= a->mf[f];
        a->md[f] = a->rhob[i] * U;
      } else if (k == OUTF) {
        a->md[f] = dmax(1e-30, a->rhob[i] * (a->u[c] * g[BG_SX] + a->v[c] * g[BG_SY] + a->w[c] * g[BG_SZ]));
        out += a->md[f];
      } else if (k == INLET) inn -= a->md[f];
    }
  P->part[8 * b] = inn;
  P->part[8 * b + 1] = out;
}
/* bnd 0: interior faces only. -> flow in through inlets, flow out through outflows */
static void k_flux(Call *c) {
  FluxA a = {.P = (Plan *)c->h, .q = NUMBERS(FluxQ, c)};
  int i_ = 0;
  FLUX_A(KA_LOAD)
  if (!a.P->geo || (a.q.comp != 0 && !a.Grho) || (a.mf && a.q.init == 0 && a.q.t0 != 0 && (!a.rc1 || !a.rc2))) {
    c->err = "not ready";
    return;
  }
  par(a.P->nB, flux_task, &a);
  c->q[0] = part_sum(a.P, 0);
  c->q[1] = part_sum(a.P, 1);
}
