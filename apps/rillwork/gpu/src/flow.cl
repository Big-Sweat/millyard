#ifdef FLOW
/* ---------- a whole steady iteration at constant density: the loops of iterate(), flux(), pcorr(), scalar() and turbulence() in solver.js ----------
   Cells are in the order of the solver's sweeps. A face appears twice, once in the row of each of its cells, with everything turned outward from that
   cell, so every kernel loops over cells and writes only its own. What belongs to a face (its mass flux) is kept once, at the place of the owner's
   entry: tp gives that place, as it is for the owner and as ~place for the neighbour. NONE marks unused places.
   Fields are extended, everything formed from their differences is single precision. Sources and boundary terms enter as residuals, so the large
   parts that cancel (d u against b, pressure against itself) are never formed.
   E1: area vector and gD; E2: from the cell to the face, own weight; E3: from the neighbour to the face; E4: skewness offset, 1 where it matters
   C1: M0 M1 M2 volume; C2: M3 M4 M5 half surface; C3: wall distance, thickness across the wall
   bA: area vector, gD; bR: from cell to face, area; bK: fixed velocity, kind; bQ: pressure, turbulence intensity, viscosity ratio (Spalart-Allmaras: nut / nu), 1 where a wall slips
   bU: velocity, mass flux; bT: k, omega or nut, share of the last flux, y+ scale; bW: mw, ws, utau, 0; bP: pressure */
#define NONE (-2147483647 - 1)
#define K_WALL 0
#define K_INLET 1
#define K_POUT 2
#define K_SYM 3
/* constants C[] */
#define c_rho C[0]
#define c_mu C[1]
#define c_alu C[2]
#define c_alp C[3]
#define c_limtol C[4]
#define c_ho C[5]
#define c_con C[6]
#define c_local C[7]
#define c_u0 C[8]
#define c_full C[9]
#define c_almut C[10]
#define c_cap C[11]
#define c_ref C[12]
#define c_have C[14]
/* 13: relaxation of k, 15: second order for turbulence, 16: relaxation of omega or nut, 17: outlets present */
/* results F[]: four each */
#define F_UREF 0
/* With GAS density and viscosity belong to each cell (rm), temperature is solved, and pressure inlets and far fields are known. Further constants: */
#ifdef GAS
#define K_PIN 4
#define K_FAR 6
#define RMARG , global const float2 *rm
#define RHO(i) rm[i].x
#define MU(i) rm[i].y
#define c_comp C[20]
#define c_cp C[21]
#define c_R C[22]
#define c_pop C[23]
#define c_gm C[24]
#define c_k0 C[25]
#define c_Prt C[26]
#define c_shock C[32]
#define c_damp C[34]
#define c_tol C[38]
/* 27: relaxation of T, 28: of density, 29: second order for T, 30: Sutherland, 33: inlets follow the viscosity, 35: heat from friction at constant density,
   36: wall terms of the thermal add-on, 37: conductivity, 40: highest speed or 0, 41: lowest temperature */
#else
#define RMARG
#define RHO(i) c_rho
#define MU(i) c_mu
#endif
#define F_RANGE 4
#define PACE 2.0f
#define PFLOOR 0.03f
#define PTURN 0.05f
#define CMU 0.09f
#define KAPPA 0.4187f
#define ROW(i) int o = sp[(i) >> 5] + ((i) & 31), oe_ = sp[((i) >> 5) + 1]; o < oe_; o += 32
#define BND(i) int b = bp[i]; b >= 0 && b < nb && bo[b] == (i); b++

static float dot3(float4 a, float4 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static float4 group_max(float4 v, local float4 *t) {
  const uint l = (uint)get_local_id(0), n = (uint)get_local_size(0);
  t[l] = v;
  barrier(CLK_LOCAL_MEM_FENCE);
  for (uint k = 1u; k < n; k *= 2u) {
    if (l % (2u * k) == 0u && l + k < n) t[l] = fmax(t[l], t[l + k]);
    barrier(CLK_LOCAL_MEM_FENCE);
  }
  return l == 0u ? t[0] : v;
}
/* outward mass flux of entry o */
static float out_flux(global const ext *md, const int q) { return q >= 0 ? ext_float(md[q]) : -ext_float(md[~q]); }

/* ---- sums and ranges ---- */
kernel void f_total(global const float4 *part, global float4 *F, local float4 *t, const uint ng, const uint slot) {
  float4 v = (float4)(0.0f);
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) v += part[k];
  v = group_sum(v, t);
  if (get_local_id(0) == 0) F[slot] = v;
}
/* largest speed (with the fixed boundary speeds) and the spread of each velocity component */
kernel void f_range(global const ext *u, global const ext *v, global const ext *w, global float4 *part, local float4 *t, const uint n, const uint K) {
  const uint ls = (uint)get_local_size(0), g = (uint)get_group_id(0), i0 = g * ls * K + (uint)get_local_id(0);
  float4 a = (float4)(-1e30f, -1e30f, -1e30f, 0.0f), b = a;
  for (uint k = 0u; k < K; k++) {
    const uint i = i0 + k * ls;
    if (i < n) {
      const float4 q = (float4)(ext_float(u[i]), ext_float(v[i]), ext_float(w[i]), 0.0f);
      a = fmax(a, (float4)(q.x, q.y, q.z, dot3(q, q)));
      b = fmax(b, -q);
    }
  }
  a = group_max(a, t);
  if (get_local_id(0) == 0) part[2u * g] = a;
  barrier(CLK_LOCAL_MEM_FENCE);
  b = group_max(b, t);
  if (get_local_id(0) == 0) part[2u * g + 1u] = b;
}
kernel void f_range2(global const float4 *part, global float *F, global const float *C, local float4 *t, const uint ng) {
  float4 a = (float4)(-1e30f), b = a;
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) {
    a = fmax(a, part[2u * k]);
    b = fmax(b, part[2u * k + 1u]);
  }
  a = group_max(a, t);
  barrier(CLK_LOCAL_MEM_FENCE);
  b = group_max(b, t);
  if (get_local_id(0) == 0) {
    F[F_UREF] = fmax(sqrt(a.w), fmax(c_u0, 1e-15f));
    F[F_RANGE] = c_limtol * (a.x + b.x);
    F[F_RANGE + 1] = c_limtol * (a.y + b.y);
    F[F_RANGE + 2] = c_limtol * (a.z + b.z);
  }
}

/* ---- gradients by least squares; mode 0 plain, 1 Venkatakrishnan (velocity), 2 strictly monotone ---- */
static float4 solve3(const float4 a, const float4 b, const float4 g) {
  return (float4)(a.x * g.x + a.y * g.y + a.z * g.z, a.y * g.x + b.x * g.y + b.y * g.z, a.z * g.x + b.y * g.y + b.z * g.z, 0.0f);
}
static float limit_soft(const float d, const float D, const float e) {
  const float s = fmax(fmax(fabs(d), fabs(D)), fmax(e, 1e-30f)), a = d / s, b = D / s, c = e / s;
  return (b * b + c * c + 2.0f * a * b) / (b * b + 2.0f * a * a + a * b + c * c);
}
kernel void f_grad(global const int *sp, global const int *col, global const int *tp, global const float4 *E2, global const float4 *E3,
                   global const float4 *C1, global const float4 *C2, global const int *bp, global const int *bo, global const float4 *bR,
                   global const ext *f, global const ext *fb, global float4 *G, const uint n, const uint nb_, const uint mode) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid, nb = (int)nb_;
  const ext c = f[i];
  float4 g = (float4)(0.0f);
  float lo = 0.0f, hi = 0.0f;
  for (ROW(i)) {
    if (tp[o] == NONE) continue;
    const float4 d = E2[o] - E3[o];
    const float q = ext_diff(f[col[o]], c);
    g += q / dot3(d, d) * d;
    lo = fmin(lo, q);
    hi = fmax(hi, q);
  }
  for (BND(i)) {
    const float4 d = bR[b];
    const float q = ext_diff(fb[b], c);
    g += q / dot3(d, d) * d;
    lo = fmin(lo, q);
    hi = fmax(hi, q);
  }
  g = solve3(C1[i], C2[i], g);
  if (mode) {
    float L = 1.0f;
    const float room = fmin(hi, -lo);
    for (ROW(i)) {
      const float d = fabs(dot3(g, E2[o]));
      if (tp[o] != NONE && d > 1e-30f) L = fmin(L, room / d);
    }
    for (BND(i)) {
      const float d = fabs(dot3(g, bR[b]));
      if (d > 1e-30f) L = fmin(L, room / d);
    }
    g *= L;
  }
  G[i] = g;
}
/* the three velocity components together */
kernel void f_gradu(global const int *sp, global const int *col, global const int *tp, global const float4 *E2, global const float4 *E3,
                    global const float4 *C1, global const float4 *C2, global const int *bp, global const int *bo, global const float4 *bR,
                    global const ext *u, global const ext *v, global const ext *w, global const float4 *bU, global const float *F, global float4 *Gu,
                    global float4 *Gv, global float4 *Gw, const uint n, const uint nb_, const uint mode) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid, nb = (int)nb_;
  const ext cu = u[i], cv = v[i], cw = w[i];
  float4 gu = (float4)(0.0f), gv = gu, gw = gu, lo = gu, hi = gu;
  for (ROW(i)) {
    if (tp[o] == NONE) continue;
    const float4 d = E2[o] - E3[o];
    const int j = col[o];
    const float4 q = (float4)(ext_diff(u[j], cu), ext_diff(v[j], cv), ext_diff(w[j], cw), 0.0f);
    const float r = 1.0f / dot3(d, d);
    gu += q.x * r * d;
    gv += q.y * r * d;
    gw += q.z * r * d;
    lo = fmin(lo, q);
    hi = fmax(hi, q);
  }
  for (BND(i)) {
    const float4 d = bR[b], U = bU[b];
    const float4 q = (float4)(ext_diff(ext_of(U.x), cu), ext_diff(ext_of(U.y), cv), ext_diff(ext_of(U.z), cw), 0.0f);
    const float r = 1.0f / dot3(d, d);
    gu += q.x * r * d;
    gv += q.y * r * d;
    gw += q.z * r * d;
    lo = fmin(lo, q);
    hi = fmax(hi, q);
  }
  gu = solve3(C1[i], C2[i], gu);
  gv = solve3(C1[i], C2[i], gv);
  gw = solve3(C1[i], C2[i], gw);
  if (mode) {
    float4 L = (float4)(1.0f);
    const float ex = F[F_RANGE], ey = F[F_RANGE + 1], ez = F[F_RANGE + 2];
    int o = sp[i >> 5] + (i & 31), b = bp[i];
    const int e = sp[(i >> 5) + 1];
    for (;;) { /* own faces first, then those on the boundary */
      float4 r;
      if (o < e) {
        r = E2[o];
        const int skip = tp[o] == NONE;
        o += 32;
        if (skip) continue;
      } else if (b >= 0 && b < nb && bo[b] == i) r = bR[b++];
      else break;
      const float a = dot3(gu, r), c = dot3(gv, r), d = dot3(gw, r);
      if (fabs(a) > 1e-30f) L.x = fmin(L.x, limit_soft(a, a > 0.0f ? hi.x : lo.x, ex));
      if (fabs(c) > 1e-30f) L.y = fmin(L.y, limit_soft(c, c > 0.0f ? hi.y : lo.y, ey));
      if (fabs(d) > 1e-30f) L.z = fmin(L.z, limit_soft(d, d > 0.0f ? hi.z : lo.z, ez));
    }
    gu *= L.x;
    gv *= L.y;
    gw *= L.z;
  }
  Gu[i] = gu;
  Gv[i] = gv;
  Gw[i] = gw;
}
/* boundary value carried out along the gradient, except where the pressure is given (value: what stands there) */
kernel void f_carry(global const int *bo, global const float4 *bR, global const float4 *bK, global const float4 *bQ, global const ext *f,
                    global const float4 *G, global ext *fb, const uint nb, const uint how
#ifdef GAS
                    , global const float4 *bH
#endif
) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b];
#ifdef GAS
  const int kind = (int)bK[b].w;
  if (kind == K_POUT || kind == K_PIN || kind == K_FAR) { /* the pressure stands there already; its correction is nothing where it is given */
    if (how != 2u) fb[b] = bH[b].z == 2.0f ? ext_of(0.0f) : f[i];
    return;
  }
#endif
  if ((int)bK[b].w == K_POUT) fb[b] = ext_of(how == 2u ? bQ[b].x : 0.0f);
  else fb[b] = how == 0u ? f[i] : ext_addf(f[i], dot3(G[i], bR[b]));
}
/* mean pressure gradient that matches the force on each cell */
kernel void f_force(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                    global const float4 *E3, global const float4 *C1, global const int *bp, global const int *bo, global const float4 *bA,
                    global const ext *p, global const ext *bP, global const float4 *Gp, global float4 *Gm, const uint n, const uint nb_
#ifdef GAS
                    , global const float *C
#endif
) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid, nb = (int)nb_;
  const ext c = p[i];
  const float4 g = Gp[i];
  float4 s = (float4)(0.0f);
  for (ROW(i)) {
    if (tp[o] == NONE) continue;
    const int j = col[o];
#ifdef GAS
    if (c_shock > 0.0f) { /* plain weighted mean: always between its neighbours */
      s += (1.0f - E2[o].w) * ext_diff(p[j], c) * E1[o];
      continue;
    }
#endif
    s += 0.5f * (dot3(g, E2[o]) + ext_diff(p[j], c) + dot3(Gp[j], E3[o])) * E1[o];
  }
  for (BND(i)) s += ext_diff(bP[b], c) * bA[b];
  Gm[i] = s / C1[i].w;
}

/* ---- momentum ---- */
kernel void f_mom(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                  global const float4 *E3, global const float4 *C1, global const float4 *C2, global const int *bp, global const int *bo,
                  global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bU, global const float4 *bW,
                  global const ext *u, global const ext *v, global const ext *w, global const float4 *Gu, global const float4 *Gv,
                  global const float4 *Gw, global const float4 *Gm, global const float *mut, global const ext *md, global const float *C,
                  global const float *F, global float *val, global float *s, global float *di, global float4 *rhs, global float4 *x,
                  global float4 *D4, global float4 *part, local float4 *t, const uint n, const uint nb_ RMARG) {
  const uint gid = (uint)get_global_id(0);
  const int i = (int)gid, nb = (int)nb_;
  float4 sums = (float4)(0.0f);
  if (gid < n) {
    const ext cu = u[i], cv = v[i], cw = w[i];
    const float4 gu = Gu[i], gv = Gv[i], gw = Gw[i];
    const float mc = MU(i) + mut[i], V = C1[i].w, Uref = F[F_UREF];
    float4 r = (float4)(0.0f);
    float off = 0.0f, own = 0.0f, thr = 0.0f; /* sum of the links, everything else on the diagonal, mass passing through */
    for (ROW(i)) {
      const int q = tp[o], j = col[o];
      if (q == NONE) {
        val[o] = 0.0f;
        continue;
      }
      const float4 A = E1[o], a = E2[o], c = E3[o], d = a - c, hu = Gu[j], hv = Gv[j], hw = Gw[j];
      const float f = out_flux(md, q), x1 = a.w, x2 = 1.0f - x1, mu = x1 * mc + x2 * (MU(j) + mut[j]), link = mu * A.w + fmax(-f, 0.0f);
      const float4 ku = x1 * gu + x2 * hu, kv = x1 * gv + x2 * hv, kw = x1 * gw + x2 * hw, T = A - A.w * d;
      float4 z = mu * (float4)(dot3(ku, T), dot3(kv, T), dot3(kw, T), 0.0f);
      if (c_full > 0.0f) z += mu * (A.x * ku + A.y * kv + A.z * kw);
#ifdef GAS
      if (c_comp > 0.0f) z -= mu * (2.0f / 3.0f) * (ku.x + kv.y + kw.z) * A;
#endif
      if (c_ho > 0.0f) z -= f * (f >= 0.0f ? (float4)(dot3(gu, a), dot3(gv, a), dot3(gw, a), 0.0f) : (float4)(dot3(hu, c), dot3(hv, c), dot3(hw, c), 0.0f));
      r += z + link * (float4)(ext_diff(u[j], cu), ext_diff(v[j], cv), ext_diff(w[j], cw), 0.0f);
      val[o] = -link;
      off += link;
      thr += 0.5f * fabs(f);
    }
    const float4 U = (float4)(ext_float(cu), ext_float(cv), ext_float(cw), 0.0f);
    for (BND(i)) {
      const float4 A = bA[b], B = bU[b], N = A / bR[b].w;
      const int kind = (int)bK[b].w;
      const float mw = bW[b].x, d = mw * A.w;
      if (kind == K_WALL || kind == K_SYM) {
        const float4 e = kind == K_WALL ? U - B : U;
        const float un = dot3(e, N);
        if (kind == K_WALL) {
          if (mw > 0.0f) {
            r -= d * (e - un * N);
            own += d + d * bW[b].y;
          }
        } else {
          r -= d * un * N;
          own += d;
        }
      } else {
        const float f = B.w, q = (
#ifdef GAS
          kind == K_FAR ||
#endif
          kind == K_INLET ? d : 0.0f) + fmax(-f, 0.0f);
        r += q * (B - U);
        own += q;
        thr += 0.5f * fabs(f);
      }
    }
    r -= Gm[i] * V;
    own += fmax(0.02f * RHO(i) * Uref * C2[i].w - (off + own), 0.0f);
    const float d = off + own;
    sums = (float4)(fabs(r.x), fabs(r.y), fabs(r.z), d * fmax(sqrt(dot3(U, U)), 0.02f * Uref));
#ifdef GAS
    if (C[39] > 0.0f) { /* turbulent */
#else
    if (c_full > 0.0f) {
#endif
      const float a = gu.y + gv.x, b = gu.z + gw.x, c = gv.z + gw.y;
      thr += PTURN * RHO(i) * V * sqrt(2.0f * (gu.x * gu.x + gv.y * gv.y + gw.z * gw.z) + a * a + b * b + c * c);
    }
    const float h = 1.0f / c_alu - 1.0f, hold = c_local > 0.0f ? fmin(h, fmax(PACE * h * thr / d, PFLOOR)) : h, y = d * hold, D = d + y;
    const float rest = c_con > 0.0f ? own + y : D, least = c_local > 0.0f && c_con > 0.0f ? fmin(y, 0.08f * D) : 0.08f * D;
    s[i] = own + y;
    di[i] = 1.0f / D;
    rhs[i] = (float4)(r.x, r.y, r.z, 0.0f);
    x[i] = (float4)(0.0f);
    D4[i] = (float4)(V / D, V / fmax(rest, least), y / D, thr);
  }
  sums = group_sum(sums, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = sums;
}
kernel void f_addu(global const float4 *x, global ext *u, global ext *v, global ext *w, const uint n) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float4 a = x[i];
  u[i] = ext_addf(u[i], a.x);
  v[i] = ext_addf(v[i], a.y);
  w[i] = ext_addf(w[i], a.z);
}

/* ---- face flux with pressure smoothing ---- */
/* flux through the face that interpolation of the velocities gives, in extended precision: the fluxes of a cell must add up to nothing */
static ext face_flux(global const ext *u, global const ext *v, global const ext *w, global const float4 *Gu, global const float4 *Gv,
                     global const float4 *Gw, const float4 A, const float4 k, const float x2, const int i, const int j) {
  float4 c = (float4)(0.0f);
  if (k.w > 0.0f) {
    const float x1 = 1.0f - x2;
    c = (float4)(dot3(x1 * Gu[i] + x2 * Gu[j], k), dot3(x1 * Gv[i] + x2 * Gv[j], k), dot3(x1 * Gw[i] + x2 * Gw[j], k), 0.0f);
  }
  ext f = ext_mulf(ext_addf(u[i], x2 * ext_diff(u[j], u[i]) + c.x), A.x);
  f = ext_add(f, ext_mulf(ext_addf(v[i], x2 * ext_diff(v[j], v[i]) + c.y), A.y));
  return ext_add(f, ext_mulf(ext_addf(w[i], x2 * ext_diff(w[j], w[i]) + c.z), A.z));
}
kernel void f_flux(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                   global const float4 *E3, global const float4 *E4, global const ext *u, global const ext *v, global const ext *w,
                   global const ext *p, global const float4 *Gu, global const float4 *Gv, global const float4 *Gw, global const float4 *Gm,
                   global const float4 *D4, global const float *share, global const float *C, global ext *md, const uint n
#ifdef GAS
                   RMARG, global const float4 *Gr, global float *rf
#endif
) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid;
  const float4 g = Gm[i], di = D4[i];
  const ext pc = p[i];
  for (ROW(i)) {
    const int j = col[o];
    if (tp[o] < 0) continue; /* the owner does it (NONE is negative too) */
    const float4 A = E1[o], a = E2[o], dj = D4[j];
    const float x1 = a.w, x2 = 1.0f - x1;
    float f = -(x1 * di.x + x2 * dj.x) * A.w * (ext_diff(p[j], pc) - dot3(x1 * g + x2 * Gm[j], a - E3[o]));
    if (c_have > 0.0f) f += (x1 * di.z + x2 * dj.z) * share[o];
    const ext U = ext_addf(face_flux(u, v, w, Gu, Gv, Gw, A, E4[o], x2, i, j), f);
#ifdef GAS
    float r = c_rho;
    if (c_comp > 0.0f) { /* density from upstream, along its limited slope */
      const int up = ext_float(U) >= 0.0f, c = up ? i : j;
      r = fmax(0.1f * RHO(c), RHO(c) + dot3(Gr[c], up ? a : E3[o]));
    }
    rf[o] = r;
    md[o] = ext_mulf(U, r);
#else
    md[o] = ext_mulf(U, c_rho);
#endif
  }
}
/* the share of each flux that interpolation of the velocities does not give, kept for the next iteration */
kernel void f_share(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                    global const float4 *E4, global const ext *u, global const ext *v, global const ext *w, global const float4 *Gu,
                    global const float4 *Gv, global const float4 *Gw, global const ext *md, global const float *C, global float *share,
                    const uint n
#ifdef GAS
                    , global const float *rf
#endif
) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid;
  for (ROW(i)) {
    if (tp[o] < 0) continue;
#ifdef GAS
    const ext vol = ext_divf(md[o], rf[o]);
#else
    const ext vol = ext_addf(ext_mulf(md[o], C[18]), ext_float(md[o]) * C[19]);
#endif
    share[o] = ext_diff(vol, face_flux(u, v, w, Gu, Gv, Gw, E1[o], E4[o], 1.0f - E2[o].w, i, col[o]));
  }
}
kernel void f_fluxb(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global float4 *bU,
                    global float4 *bT, global const ext *bP, global const ext *u, global const ext *v, global const ext *w, global const ext *p,
                    global const float4 *Gm, global const float4 *D4, global const float *C, const uint nb, const uint what
#ifdef GAS
                    , global const float2 *bM
#endif
) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b], kind = (int)bK[b].w;
  const float4 A = bA[b], U = (float4)(ext_float(u[i]), ext_float(v[i]), ext_float(w[i]), 0.0f);
  float f = dot3(U, A);
#ifdef GAS /* f_openb does the first part */
  bT[b].z = bU[b].w / bM[b].x - f;
  return;
#endif
  if (what == 0u) {
    if (kind != K_POUT) return;
    f -= D4[i].x * A.w * (ext_diff(bP[b], p[i]) - dot3(Gm[i], bR[b]));
    if (c_have > 0.0f) f += D4[i].z * bT[b].z;
    bU[b].w = c_rho * f;
  } else bT[b].z = bU[b].w / c_rho - f;
}

/* ---- pressure correction ---- */
kernel void f_pmat(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                   global const int *bp, global const int *bo, global const float4 *bA, global const float4 *bK, global const float4 *bU,
                   global const float4 *D4, global const ext *md, global const float *C, global float *a, global float *s, global float *r,
                   global float4 *part, local float4 *t, const uint n, const uint nb_) {
  const uint gid = (uint)get_global_id(0);
  const int i = (int)gid, nb = (int)nb_;
  float4 sums = (float4)(0.0f);
  if (gid < n) {
    const float Di = D4[i].y;
    ext sum = ext_of(0.0f);
    float q = 0.0f;
    for (ROW(i)) {
      const int e = tp[o];
      a[o] = 0.0f;
      if (e == NONE) continue;
      const float x1 = E2[o].w;
      a[o] = -c_rho * (x1 * Di + (1.0f - x1) * D4[col[o]].y) * E1[o].w;
      sum = ext_add(sum, e >= 0 ? md[e] : ext_mulf(md[~e], -1.0f));
    }
    for (BND(i)) {
      sum = ext_addf(sum, bU[b].w);
      if ((int)bK[b].w == K_POUT) q += c_rho * Di * bA[b].w;
      sums.z += fmax(-bU[b].w, 0.0f);
    }
    const float m = ext_float(sum);
    s[i] = q;
    r[i] = -m;
    sums.x = fabs(m);
    sums.y = -m;
    sums.w = m * m;
  }
  sums = group_sum(sums, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = sums;
}
/* closed domain: what cannot leave is spread evenly */
kernel void f_even(global float *r, global const float4 *F, const uint n, const uint slot) {
  const uint i = (uint)get_global_id(0);
  if (i < n) r[i] -= F[slot].y / (float)n;
}
/* pressure correction from the solver's answer; ref: cell that keeps its pressure in a closed domain, or -1 */
kernel void f_take(global const ext *e, global ext *pc, const uint n, const float scale, const int ref) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  ext a = e[i];
  if (ref >= 0) a = ext_add(a, ext_mulf(e[ref], -1.0f));
  pc[i] = ext_mulf(a, scale);
}
kernel void f_correct(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                      global const ext *pc, global const float4 *G, global const float4 *D4, global const float *C, global ext *md, global ext *u,
                      global ext *v, global ext *w, global ext *p, const uint n) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid;
  const float Di = D4[i].y;
  const ext c = pc[i];
  for (ROW(i)) {
    if (tp[o] < 0) continue;
    const int j = col[o];
    const float x1 = E2[o].w;
    md[o] = ext_addf(md[o], -c_rho * (x1 * Di + (1.0f - x1) * D4[j].y) * E1[o].w * ext_diff(pc[j], c));
  }
  const float4 g = G[i];
  u[i] = ext_addf(u[i], -Di * g.x);
  v[i] = ext_addf(v[i], -Di * g.y);
  w[i] = ext_addf(w[i], -Di * g.z);
  p[i] = ext_add(p[i], ext_mulf(c, c_alp));
}
/* boundary fluxes after the correction, and what flows in */
kernel void f_correctb(global const int *bo, global const float4 *bA, global const float4 *bK, global float4 *bU, global const ext *pc,
                       global const float4 *D4, global const float *C, global float4 *part, local float4 *t, const uint nb) {
  const uint b = (uint)get_global_id(0);
  float4 v = (float4)(0.0f);
  if (b < nb) {
    if ((int)bK[b].w == K_POUT) bU[b].w += c_rho * D4[bo[b]].y * bA[b].w * ext_float(pc[bo[b]]);
    v.x = fmax(-bU[b].w, 0.0f);
  }
  v = group_sum(v, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = v;
}
kernel void f_level(global ext *p, global ext *hold, const uint n, const int ref, const uint step) {
  const uint i = (uint)get_global_id(0);
  if (step == 0u) {
    if (i == 0u) hold[0] = ext_mulf(p[ref], -1.0f);
  } else if (i < n) p[i] = ext_add(p[i], hold[0]);
}
#endif
#ifdef FLOW
/* ---- near-wall solution of the SST model: logarithms at y+ = 0.2 * 1.25^j of speed, omega and production of k, 44 each, one after the other ---- */
#define SST_N 44
#define SST_L0 (-1.6094379124f)
#define SST_H 0.2231435513f
static float sst_at(global const float *A, const float y, const float lo, const float hi) {
  const float x = (log(y) - SST_L0) / SST_H;
  if (x <= 0.0f) return exp(A[0] + lo * x * SST_H);
  if (x >= (float)(SST_N - 1)) return exp(A[SST_N - 1] + hi * (x - (float)(SST_N - 1)) * SST_H);
  const int j = (int)x;
  return exp(A[j] + (x - (float)j) * (A[j + 1] - A[j]));
}
static float sst_u(global const float *A, const float y) { return y < 0.2f ? y : sst_at(A, y, 1.0f, 0.1f); }
static float sst_row(global const float *A, const int j) { return A[j] + SST_L0 + (float)j * SST_H; }
static float sst_y(global const float *A, const float R) {
  const float x = log(R);
  int a = 0, b = SST_N - 1;
  if (x <= sst_row(A, 0)) return sqrt(R);
  if (x >= sst_row(A, b)) return exp(SST_L0 + (float)b * SST_H + (x - sst_row(A, b)) / 1.1f);
  while (b - a > 1) {
    const int m = (a + b) >> 1;
    if (sst_row(A, m) <= x) a = m;
    else b = m;
  }
  return exp(SST_L0 + ((float)a + (x - sst_row(A, a)) / (sst_row(A, b) - sst_row(A, a))) * SST_H);
}

/* ---- boundary values and wall laws; model 0 laminar, 1 SST, 2 Spalart-Allmaras ---- */
kernel void f_bc(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bQ,
                 global float4 *bU, global float4 *bT, global float4 *bW, global ext *bP, global const ext *u, global const ext *v,
                 global const ext *w, global const ext *p, global const ext *k, global const ext *e, global const float *mut,
                 global const float4 *Gp, global const float *C, global const float *F, global const float *sst, const uint nb, const uint model,
                 const uint part) {
  /* part 0: only the velocities that follow the cell; 1: everything */
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b], kind = (int)bK[b].w, slip = bQ[b].w > 0.0f;
  const float4 A = bA[b], N = A / bR[b].w, U = (float4)(ext_float(u[i]), ext_float(v[i]), ext_float(w[i]), 0.0f);
  const float un = dot3(U, N), S = bR[b].w, nu = c_mu / c_rho, y = S / A.w;
  float4 B = bU[b];
  if (kind == K_SYM || (kind == K_WALL && slip)) {
    const float4 q = U - un * N;
    B = (float4)(q.x, q.y, q.z, 0.0f);
  } else if (kind == K_POUT) {
    const float4 q = B.w >= 0.0f ? U : B.w / (c_rho * S) * N;
    B = (float4)(q.x, q.y, q.z, B.w);
  }
  bU[b] = B;
  if (part == 0u) return;
  bP[b] = kind == K_POUT ? ext_of(bQ[b].x) : ext_addf(p[i], dot3(Gp[i], bR[b]));
  float4 T = bT[b];
  if (model && kind != K_INLET) {
    if (kind == K_POUT && B.w < 0.0f) { /* flow that comes back in brings the turbulence set for it */
      const float q2 = fmax(fmax(dot3(B, B), 0.25f * F[F_UREF] * F[F_UREF]), 1e-12f), kb = fmax(1.5f * q2 * bQ[b].y * bQ[b].y, 1e-14f);
      T.x = kb;
      T.y = model == 1u ? kb / (nu * bQ[b].z) : nu * bQ[b].z;
    } else {
      T.x = model == 1u ? ext_float(k[i]) : 0.0f;
      T.y = model == 2u && kind == K_WALL ? 0.0f : ext_float(e[i]);
    }
  }
  float4 W = (float4)(c_mu + (model ? mut[i] : 0.0f), 0.0f, 0.0f, 0.0f);
  if (kind == K_WALL) {
    const float4 d = U - B;
    const float dn = dot3(d, N);
    const float4 q = d - dn * N;
    W.x = c_mu;
    if (slip) W.x = 0.0f;
    else if (model == 0u) W.z = sqrt(c_mu * sqrt(dot3(d, d)) / y / c_rho);
    else if (model == 1u) {
      const float Ut = fmax(sqrt(dot3(q, q)), 1e-12f), uu = sst_y(sst, Ut * y / nu) * nu / y, uk = 0.5477225575f * sqrt(fmax(ext_float(k[i]), 0.0f)),
                  ys = y * fmax(uu, uk) / nu, up = sst_u(sst, ys);
      W.x = c_mu * ys / up;
      W.z = sqrt(W.x * Ut / y / c_rho);
      if (uu >= uk) W.y = fmax(2.0f / (1.0f + log(sst_u(sst, 1.05f * ys) / up) / 0.04879016417f) - 1.0f, 0.0f);
      T.w = ys;
    } else {
      const float Ut = fmax(sqrt(dot3(q, q)), 1e-12f), E = 9.793f;
      float ut = bW[b].z > 0.0f ? bW[b].z : sqrt(nu * Ut / y);
      for (int m = 0; m < 8; m++) {
        const float up = Ut / ut, ku = fmin(KAPPA * up, 50.0f), ex = exp(ku);
        /* the bracket cancels for small ku: use its series there */
        const float tail = ku < 0.5f ? ku * ku * ku * ku / 24.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f * (1.0f + ku / 7.0f)))
                                     : ex - 1.0f - ku * (1.0f + ku / 2.0f * (1.0f + ku / 3.0f)),
                    slope = ku < 0.5f ? ku * ku * ku / 6.0f * (1.0f + ku / 4.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f))) : ex - 1.0f - ku - ku * ku / 2.0f;
        const float f = up - y * ut / nu + tail / E, df = -up / ut - y / nu - KAPPA * up / ut * slope / E, r = fmax(ut - f / df, 0.3f * ut);
        const int near = fabs(r - ut) < 1e-6f * ut;
        ut = r;
        if (near) break;
      }
      const float yp = y * ut / nu;
      W.x = fmax(c_mu, c_rho * ut * ut * y / Ut);
      W.z = ut;
      if (yp > 1.0f) {
        const float up = Ut / ut, ku = fmin(KAPPA * up, 50.0f),
                    slope = ku < 0.5f ? ku * ku * ku / 6.0f * (1.0f + ku / 4.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f))) : exp(ku) - 1.0f - ku - ku * ku / 2.0f;
        W.y = fmax(2.0f / (1.0f + yp / (up * (1.0f + KAPPA * slope / E))) - 1.0f, 0.0f);
      }
    }
  }
  bT[b] = T;
  bW[b] = W;
}
/* for forces on the boundaries: pressure carried to the face, velocity in its cell */
kernel void f_wall(global const int *bo, global const float4 *bR, global const ext *u, global const ext *v, global const ext *w, global const ext *p,
                   global const float4 *Gp, global ext *out, const uint nb) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b];
  out[4u * b] = ext_addf(p[i], dot3(Gp[i], bR[b]));
  out[4u * b + 1u] = u[i];
  out[4u * b + 2u] = v[i];
  out[4u * b + 3u] = w[i];
}
/* k (which 0) or omega / nut (which 1) on the boundary as a field of its own, for the gradients */
kernel void f_pick(global const float4 *bT, global ext *fb, const uint nb, const uint which) {
  const uint b = (uint)get_global_id(0);
  if (b < nb) fb[b] = ext_of(which ? bT[b].y : bT[b].x);
}

/* ---- sources ---- */
/* q: strain or vorticity, F1, production fixed at walls (or -1), omega fixed at walls (or 0). cs: 0.075-weighted beta F1 */
kernel void f_sst1(global const int *sp, global const int *col, global const int *tp, global const float4 *E2, global const float4 *E3,
                   global const float4 *C3, global const int *bp, global const int *bo, global const float4 *bA, global const float4 *bR,
                   global const float4 *bK, global const float4 *bQ, global const float4 *bT, global const float4 *bW, global const ext *k,
                   global const ext *e, global const float *mut, global const float4 *Gu, global const float4 *Gv, global const float4 *Gw,
                   global const float4 *Gk, global const float4 *Ge, global const float *C, global const float *sst, global float4 *Q,
                   global float4 *src, const uint n, const uint nb_ RMARG) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid, nb = (int)nb_;
  const float ro = RHO(i), vi = MU(i);
  const float4 a = Gu[i], b4 = Gv[i], c4 = Gw[i];
  const float ka = ext_float(k[i]), om = ext_float(e[i]), nu = vi / ro, y = C3[i].x, xy = a.y + b4.x, xz = a.z + c4.x, yz = b4.z + c4.y,
              S = sqrt(2.0f * (a.x * a.x + b4.y * b4.y + c4.z * c4.z) + xy * xy + xz * xz + yz * yz);
  float pin = 0.0f, Gp = 0.0f, cnt = 0.0f;
  for (BND(i)) {
    if ((int)bK[b].w != K_WALL || bQ[b].w > 0.0f) continue;
    const float h = bR[b].w / bA[b].w, ys = bT[b].w, us = ys * nu / h, ut = bW[b].z;
    pin += sst_at(sst + SST_N, ys, -2.0f, -1.0f) * us * us / nu;
    Gp += ro * sst_at(sst + 2 * SST_N, ys, 4.0f, -1.0f) * ut * ut * (ut * ut / nu);
    cnt += 1.0f;
  }
  /* G1 is 1 - F1 without rounding: where omega has fallen to its floor, even the last digit of a tanh would leave a sink that holds it there for ever */
  const float cd = 2.0f * 0.856f / om * dot3(Gk[i], Ge[i]),
              a1 = fmin(fmax(sqrt(ka) / (0.09f * om * y), 500.0f * nu / (y * y * om)), 4.0f * 0.856f * ka / (fmax(cd, 1e-10f) * y * y)),
              G1 = 2.0f / (exp(2.0f * a1 * a1 * a1 * a1) + 1.0f), F1 = 1.0f - G1, m = mut[i], ga = F1 * 5.0f / 9.0f + G1 * 0.44f, be = F1 * 0.075f + G1 * 0.0828f,
              P = fmin(m * S * S, 10.0f * CMU * ro * ka * om), cr = G1 * ro * cd;
  /* omega falls with a power of the distance near a wall: decay averaged over the cell rather than taken at its centre */
  float X = 1.0f;
  for (ROW(i)) {
    if (tp[o] == NONE) continue;
    const int j = col[o];
    const float d1 = C3[j].x, e1 = ext_float(e[j]);
    const float4 d = E2[o] - E3[o];
    if (y > 1.01f * d1 && e1 > om && y - d1 >= 0.5f * sqrt(dot3(d, d))) {
      const float z = fmin(log(e1 / om) / log(y / d1), 2.2f);
      if (z < X || X == 1.0f) X = z;
    }
  }
  const float h = 0.5f * fmin(C3[i].y, 1.8f * y), W = fmin(6.0f * vi / (0.075f * ro * y * y * om), 1.0f), q = 2.0f * X;
  float R = 0.0f;
  if (!(W < 0.01f || h < 0.02f * y || q < 1.2f)) R = W * ((pow(1.0f - h / y, 1.0f - q) - pow(1.0f + h / y, 1.0f - q)) / (q - 1.0f) / (2.0f * h / y) - 1.0f);
  Q[i] = (float4)(S, F1, cnt > 0.0f ? Gp / cnt : -1.0f, cnt > 0.0f ? fmax(pin / cnt, 1e-20f) : 0.0f);
  src[i] = (float4)(fmin(ga * ro / fmax(m, 1e-12f * vi) * P, ga * ro * S * S) + fmax(cr, 0.0f),
                    be * ro * om * (1.0f + R) + fmax(-cr, 0.0f) / om, vi + m * (F1 * 0.5f + G1 * 0.856f), 0.0f);
}
/* k, with the new omega */
kernel void f_sst2(global const float4 *Q, global const ext *k, global const ext *e, global const float *mut, global const float *C,
                   global float4 *src, const uint n RMARG) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float4 q = Q[i];
  const float om = ext_float(e[i]), m = mut[i];
  src[i] = (float4)(q.z >= 0.0f ? q.z : fmin(m * q.x * q.x, 10.0f * CMU * RHO(i) * ext_float(k[i]) * om), CMU * RHO(i) * om,
                    MU(i) + m * (q.y * 0.85f + 1.0f - q.y), 0.0f);
}
static float sa_net(const float n, const float nu, const float O, const float d) {
  const float X = n / nu, X3 = X * X * X, f1 = X3 / (X3 + 357.911f), f2 = 1.0f - X / (1.0f + X * f1), kd = 0.41f * d,
              S = fmax(fmax(O + n / (kd * kd) * f2, 0.3f * O), 1e-12f), R = fmin(n / (S * kd * kd), 10.0f), R2 = R * R, g = R + 0.3f * (R2 * R2 * R2 - R),
              g2 = g * g, fw = g * pow(65.0f / (g2 * g2 * g2 + 64.0f), 1.0f / 6.0f), cw = 0.1355f / 0.1681f + 1.622f * 1.5f, r = n / d;
  return 0.1355f * S * n - cw * fw * r * r;
}
kernel void f_sa1(global const ext *nt, global const float4 *C3, global const float4 *Gu, global const float4 *Gv, global const float4 *Gw,
                  global const float4 *G, global const float *C, global float4 *Q, global float4 *src, const uint n_ RMARG) {
  const uint i = (uint)get_global_id(0);
  if (i >= n_) return;
  const float nu = MU(i) / RHO(i), n = fmax(ext_float(nt[i]), 1e-6f * nu), a = Gv[i].x - Gu[i].y, b = Gw[i].x - Gu[i].z, c = Gw[i].y - Gv[i].z,
              O = sqrt(a * a + b * b + c * c), d = C3[i].x, F = sa_net(n, nu, O, d);
  /* slope of the net growth; the step is larger than in double precision so that rounding does not swamp it */
  const float J = fmax(fmax((sa_net(0.99f * n, nu, O, d) - sa_net(1.01f * n, nu, O, d)) / (0.02f * n), -F / n), 0.0f);
  Q[i] = (float4)(O, 0.0f, -1.0f, 0.0f);
  src[i] = (float4)(RHO(i) * (F + J * n + 0.622f * 1.5f * dot3(G[i], G[i])), RHO(i) * J, (MU(i) + RHO(i) * n) * 1.5f, 0.0f);
}

/* ---- transport of k, omega or nut ---- */
/* which: 0 k, 1 omega, 2 nut. al: relaxation */
kernel void f_scal(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                   global const float4 *E3, global const float4 *C1, global const float4 *C3, global const int *bp, global const int *bo,
                   global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bU, global const float4 *bT,
                   global const ext *f, global const ext *e, global const float4 *G, global const float4 *src, global const float4 *Q,
                   global const float4 *D4, global const ext *md, global const float *C, global float *val, global float *s, global float *di,
                   global float *rhs, global float *x, global float4 *part, local float4 *t, const uint n, const uint nb_, const uint which,
                   const float al, const float second RMARG) {
  const uint gid = (uint)get_global_id(0);
  const int i = (int)gid, nb = (int)nb_;
  float4 sums = (float4)(0.0f);
  if (gid < n) {
    const ext c = f[i];
    const float4 g = G[i], q4 = src[i];
    const float fi = ext_float(c), V = C1[i].w, y = C3[i].x, ei = ext_float(e[i]), pin = which == 1u ? Q[i].w : 0.0f;
    float r = 0.0f, off = 0.0f, own = 0.0f, near = 0.0f; /* near: what the new fixed values beside walls change in the residual that is reported */
    for (ROW(i)) {
      const int q = tp[o], j = col[o];
      if (q == NONE) {
        val[o] = 0.0f;
        continue;
      }
      const float4 A = E1[o], a = E2[o], b = E3[o], d = a - b, h = G[j];
      const float m = out_flux(md, q), x1 = a.w, x2 = 1.0f - x1;
      float ga = x1 * q4.z + x2 * src[j].z;
      if (which == 1u) { /* steep fall of omega away from a wall: slope at the face from a power law instead of a straight line */
        const float dj = C3[j].x, ej = ext_float(e[j]), L = sqrt(dot3(d, d));
        const int in = y < dj;
        const float d1 = in ? y : dj, d2 = in ? dj : y, e1 = in ? ei : ej, e2 = in ? ej : ei;
        if (d2 > 1.01f * d1 && e1 > e2 && d2 - d1 >= 0.5f * L) {
          const float df = x1 * y + x2 * dj, p = fmin(log(e1 / e2) / log(d2 / d1), 2.2f), ex = p * e1 * pow(d1 / df, p) / df,
                      k = fmin(fmax(ex * (d2 - d1) / (e1 - e2), 0.3f), 1.5f), w = fmin((d2 - d1) / L, 1.0f);
          ga *= 1.0f + w * w * (k - 1.0f);
        }
      }
      const float D = ga * A.w, link = D + fmax(-m, 0.0f), df = ext_diff(f[j], c), most = 0.5f * D * fabs(df);
      float z = clamp(ga * dot3(x1 * g + x2 * h, A - A.w * d), -most, most);
      if (second > 0.0f) z -= m * (m >= 0.0f ? dot3(g, a) : dot3(h, b));
      r += z + link * df;
      if (which == 1u && Q[j].w > 0.0f) near += link * ext_diff(ext_of(Q[j].w), f[j]);
      val[o] = pin > 0.0f ? 0.0f : -link;
      off += link;
    }
    for (BND(i)) {
      const int kind = (int)bK[b].w;
      const float gb = kind == K_WALL ? MU(i) * (which == 2u ? 1.5f : 1.0f) : q4.z, fb = which == 0u ? bT[b].x : bT[b].y;
#ifdef GAS
      const int fixed = kind == K_INLET || kind == K_FAR || kind == K_PIN || (which == 2u && kind == K_WALL);
#else
      const int fixed = kind == K_INLET || (which == 2u && kind == K_WALL);
#endif
      const float d = fixed ? gb * bA[b].w : 0.0f, q = d + fmax(-bU[b].w, 0.0f);
      own += q;
      r += q * (fb - fi);
      if (fixed) { /* the cell centre is not straight behind the face centre */
        const float4 A = bA[b], X = bR[b], N = A / X.w;
        r -= d * dot3(g, X - dot3(X, N) * N);
      }
    }
    r += (q4.x - q4.y * fi) * V;
    own += q4.y * V;
    const float d = off + own;
    if (!(pin > 0.0f)) {
      sums.x = fabs(r + near);
      sums.y = fabs(d * fi);
    }
    const float h0 = 1.0f / al - 1.0f;
    float h = c_local > 0.0f ? fmin(h0, fmax(PACE * h0 * D4[i].w / d, PFLOOR)) : h0;
    if (which < 2u && c_local > 0.0f) h = fmax(h, h0 * fmin(1.0f, 1.5f * q4.y * V / d));
    if (pin > 0.0f) {
      s[i] = di[i] = 1.0f;
      rhs[i] = pin - fi;
    } else {
      s[i] = own + d * h;
      di[i] = 1.0f / (d * (1.0f + h));
      rhs[i] = r;
    }
    x[i] = 0.0f;
  }
  sums = group_sum(sums, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = sums;
}
/* the change, held within a factor of ten (k and omega) and above least */
kernel void f_adds(global const float *x, global const float4 *Q, global ext *f, const uint n, const uint which, const float least) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float was = ext_float(f[i]);
  ext a = ext_addf(f[i], x[i]);
  const float v = ext_float(a);
  if (which == 1u && Q[i].w > 0.0f) a = ext_of(Q[i].w);
  else if (which < 2u) {
    if (!(v > 0.1f * was)) a = ext_of(0.1f * was);
    else if (which == 0u || which == 1u) {
      if (v > 10.0f * was) a = ext_of(10.0f * was);
    }
  }
  if (!(ext_float(a) > least)) a = ext_of(least);
  f[i] = a;
}
kernel void f_eddy(global const ext *k, global const ext *e, global const float4 *Q, global const float4 *C3, global const float *C,
                   global float *mut, const uint n, const uint model RMARG) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float ei = ext_float(e[i]);
  float v;
  if (model == 2u) {
    const float X = fmax(ei, 0.0f) * RHO(i) / MU(i), X3 = X * X * X;
    v = MU(i) * X * (X3 / (X3 + 357.911f));
  } else {
    const float ka = ext_float(k[i]), y = C3[i].x, a = fmax(2.0f * sqrt(ka) / (0.09f * ei * y), 500.0f * MU(i) / RHO(i) / (y * y * ei));
    v = RHO(i) * 0.31f * ka / fmax(0.31f * ei, Q[i].x * tanh(a * a));
  }
  v = fmin(v, c_cap * MU(i));
  mut[i] += c_almut * (v - mut[i]);
}
/* fields to and from the caller's order */
kernel void f_gather(global const int *perm, global const ext *f, global ext *out, const uint n) {
  const uint i = (uint)get_global_id(0);
  if (i < n) out[perm[i]] = f[i];
}
/* sum of all words of a buffer, in one part for each work-group: tells whether what was read is what the card holds */
kernel void f_check(global const uint *x, global uint *part, local uint *t, const uint words) {
  const uint l = (uint)get_local_id(0), n = (uint)get_local_size(0);
  uint s = 0u;
  for (uint k = (uint)get_global_id(0); k < words; k += (uint)get_global_size(0)) s += x[k];
  t[l] = s;
  barrier(CLK_LOCAL_MEM_FENCE);
  if (l == 0u) {
    for (uint k = 1u; k < n; k++) s += t[k];
    part[get_group_id(0)] = s;
  }
}
#endif
