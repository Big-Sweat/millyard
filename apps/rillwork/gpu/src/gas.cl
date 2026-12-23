#ifdef GAS
/* ---------- temperature, ideal gas and open boundaries: energy(), props(), applyBC(), totalPressureFace() and the gas parts of flux() and pcorr() ----------
   rm: density and viscosity of each cell; rf: density on each inner face at the owner's place
   bX: temperature given at the face (wall, far field, total or backflow), heat transfer coefficient, outside temperature, heat mode 0 flux 1 temperature 2 convection
   bK: also the velocity given at inlets and far away; bQ.x: pressure given (far, outlet, total)
   bH: conductivity over cp, heat flux of the wall, what is given there (0 nothing, 1 all from inside or fixed temperature, 2 pressure, 255 all from outside),
       temperature carried along the wall to the foot of the cell centre
   bM: density and viscosity on the face */

/* rises to a power, less one, without losing small changes */
static float pow1(const float x, const float k) { return expm1(k * log1p(x)); }
static float along(const float4 g, const float4 r, const float4 A) { /* r = (cell to face, area) */
  const float4 N = A / r.w;
  return dot3(g, r - dot3(r, N) * N);
}
static float4 vel(global const ext *u, global const ext *v, global const ext *w, const int i) {
  return (float4)(ext_float(u[i]), ext_float(v[i]), ext_float(w[i]), 0.0f);
}
static float4 vel_diff(global const ext *u, global const ext *v, global const ext *w, const int j, const int i) {
  return (float4)(ext_diff(u[j], u[i]), ext_diff(v[j], v[i]), ext_diff(w[j], w[i]), 0.0f);
}

/* ---- spreads for the limiters and the speed on the boundary ---- */
kernel void f_span(global const float4 *part, global float *F, global const float *C, local float4 *t, const uint ng, const uint to) {
  float4 a = (float4)(-1e30f), b = a;
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) {
    a = fmax(a, part[2u * k]);
    b = fmax(b, part[2u * k + 1u]);
  }
  a = group_max(a, t);
  barrier(CLK_LOCAL_MEM_FENCE);
  b = group_max(b, t);
  if (get_local_id(0) == 0) {
    F[to] = c_tol * (a.x + b.x);
    if (to == 1u) F[2] = c_tol * (a.y + b.y);
  }
}
kernel void f_speedb(global const float4 *bU, global float4 *part, local float4 *t, const uint nb) {
  const uint b = (uint)get_global_id(0);
  float4 a = (float4)(0.0f);
  if (b < nb) a.x = dot3(bU[b], bU[b]);
  a = group_max(a, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = a;
}
kernel void f_speedb2(global const float4 *part, global float *F, local float4 *t, const uint ng) {
  float4 a = (float4)(0.0f);
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) a = fmax(a, part[k]);
  a = group_max(a, t);
  if (get_local_id(0) == 0) F[F_UREF] = fmax(F[F_UREF], sqrt(a.x));
}

/* gradient with the smooth limiter; F[span]: changes smaller than this pass untouched */
kernel void f_gradl(global const int *sp, global const int *col, global const int *tp, global const float4 *E2, global const float4 *E3,
                    global const float4 *C1, global const float4 *C2, global const int *bp, global const int *bo, global const float4 *bR,
                    global const ext *f, global const ext *fb, global float4 *G, global const float *F, const uint n, const uint nb_, const uint span) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid, nb = (int)nb_;
  const ext c = f[i];
  float4 g = (float4)(0.0f);
  float lo = 0.0f, hi = 0.0f, L = 1.0f;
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
  const float e = F[span];
  for (ROW(i)) {
    const float d = dot3(g, E2[o]);
    if (tp[o] != NONE && fabs(d) > 1e-30f) L = fmin(L, limit_soft(d, d > 0.0f ? hi : lo, e));
  }
  for (BND(i)) {
    const float d = dot3(g, bR[b]);
    if (fabs(d) > 1e-30f) L = fmin(L, limit_soft(d, d > 0.0f ? hi : lo, e));
  }
  G[i] = L * g;
}

/* ---- density and viscosity ---- */
kernel void f_props(global const ext *p, global const ext *T, global float2 *rm, global const float *C, const uint n, const float al) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float t = ext_float(T[i]);
  float2 a = rm[i];
  if (c_comp > 0.0f) {
    const float r = fmax(ext_float(ext_addf(p[i], c_pop)), 0.02f * c_pop) / (c_R * t);
    a.x = al >= 1.0f ? r : a.x + al * (r - a.x);
  }
  if (C[30] > 0.0f) {
    const float x = t / 273.11f;
    a.y = 1.716e-5f * x * sqrt(x) * (273.11f + 110.56f) / (t + 110.56f);
  }
  rm[i] = a;
}
/* density as a field of its own, for its gradient */
kernel void f_dense(global const float2 *rm, global ext *f, const uint n) {
  const uint i = (uint)get_global_id(0);
  if (i < n) f[i] = ext_of(rm[i].x);
}

/* ---- boundary values and wall laws; part 0: only the velocities that follow the cell ---- */
kernel void f_bcg(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bQ,
                  global const float4 *bX, global float4 *bU, global float4 *bT, global float4 *bW, global ext *bP, global ext *bTe, global float4 *bH,
                  global float2 *bM, global const ext *u, global const ext *v, global const ext *w, global const ext *p, global const ext *T,
                  global const ext *k, global const ext *e, global const float *mut, global const float2 *rm, global const float4 *Gp,
                  global const float4 *GT, global const float4 *D4, global const float *C, global const float *F, global const float *sst, const uint nb, const uint model,
                  const uint part) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b], kind = (int)bK[b].w, slip = bQ[b].w > 0.0f;
  const float4 A = bA[b], R = bR[b], N = A / R.w, U = vel(u, v, w, i), X = bX[b];
  const float un = dot3(U, N), S = R.w;
  float4 B = bU[b], H = bH[b];
  float2 M = bM[b];
  if (kind == K_SYM || (kind == K_WALL && slip)) {
    const float4 q = U - un * N;
    B = (float4)(q.x, q.y, q.z, B.w);
  } else if (kind == K_POUT) {
    const float4 q = B.w >= 0.0f ? U : B.w / (M.x * S) * N;
    B = (float4)(q.x, q.y, q.z, B.w);
  }
  if (part == 0u) {
    bU[b] = B;
    return;
  }
  ext P = ext_addf(p[i], dot3(Gp[i], R)), Tb = bTe[b];
  const ext Tc = T[i];
  const float tc = ext_float(Tc);
  int in = 0; /* values come from outside */
  if (kind == K_WALL) {
    H.z = 0.0f;
    if (C[31] > 0.0f) { /* temperature is solved */
      if (C[36] > 0.0f) H.z = 4.0f; /* set after the temperature equation */
      else if (X.w == 1.0f) H.z = 1.0f;
      else {
        const float G = H.x * c_cp * A.w / S;
        Tb = ext_addf(Tc, along(GT[i], R, A) + (G > 0.0f ? H.y / G : 0.0f));
      }
    } else Tb = Tc;
  } else if (kind == K_SYM) {
    H.z = 0.0f;
    Tb = Tc;
  } else if (kind == K_FAR) {
    const float4 far = bK[b];
    const float Tf = X.x, pf = bQ[b].x, gm = c_gm, cf = sqrt(gm * c_R * Tf), uf = dot3(far, N), x = ext_diff(Tc, ext_of(Tf)) / Tf,
                dc = cf * x / (1.0f + sqrt(1.0f + x)), c0 = cf + dc, pw = gm / (gm - 1.0f);
    if (uf <= -0.999f * cf) { /* faster than sound coming in */
      H.z = 255.0f;
      P = ext_of(pf);
      Tb = ext_of(Tf);
      B = (float4)(far.x, far.y, far.z, B.w);
      in = 1;
    } else if (un >= c0) { /* and going out */
      H.z = 1.0f;
      Tb = Tc;
      B = (float4)(U.x, U.y, U.z, B.w);
    } else { /* one pressure wave travels each way; everything as a small change from the side the flow comes from */
      const float4 dU = (float4)(ext_diff(u[i], ext_of(far.x)), ext_diff(v[i], ext_of(far.y)), ext_diff(w[i], ext_of(far.z)), 0.0f);
      const float du = dot3(dU, N), a = 0.25f * (gm - 1.0f) * du, sh = dc / (gm - 1.0f), s = fmax((a + 0.5f * dc) / cf, -0.8f);
      H.z = 2.0f;
      /* in slow air the pressure answers the speed of the last iteration so strongly that each correction would overshoot: it goes part of the way */
      const ext last = bP[b];
      const float gain = c_have > 0.0f ? 0.5f * RHO(i) * c0 * D4[i].x * A.w / S : 0.0f, some = gain > 0.35f ? 0.35f / gain : 1.0f;
      if (0.5f * (un + uf) + sh < 0.0f) {
        const float y = s * (2.0f + s);
        const float4 q = far + (0.5f * du + sh) * N;
        P = ext_addf(ext_of(pf), (pf + c_pop) * pow1(y, pw));
        Tb = ext_addf(ext_of(Tf), Tf * y);
        B = (float4)(q.x, q.y, q.z, B.w);
        in = 1;
      } else {
        const float z = s > -0.8f ? (a - 0.5f * dc) / c0 : 0.2f * cf / c0 - 1.0f, y = z * (2.0f + z), pa = ext_float(ext_addf(p[i], c_pop)),
                    pl = fmax(pa, 0.02f * c_pop);
        const float4 q = U + (sh - 0.5f * du) * N;
        P = ext_addf(p[i], (pl - pa) + pl * pow1(y, pw));
        Tb = ext_addf(Tc, tc * y);
        B = (float4)(q.x, q.y, q.z, B.w);
      }
      if (some < 1.0f) P = ext_addf(last, some * ext_diff(P, last));
    }
  } else if (kind == K_POUT) {
    const int out = c_comp > 0.0f && un > sqrt(c_gm * c_R * tc);
    if (!out) P = ext_of(bQ[b].x);
    H.z = out ? 1.0f : 2.0f;
    in = B.w < 0.0f;
    Tb = in ? ext_of(X.x) : Tc;
  } else if (kind == K_PIN) {
    const float T0 = X.x, p0 = bQ[b].x;
    float vn = fmin(0.0f, B.w / (M.x * S));
    in = B.w < 0.0f;
    H.z = 2.0f;
    if (c_comp > 0.0f) {
      vn = fmax(vn, -0.999f * sqrt(2.0f * c_cp * T0 * (c_gm - 1.0f) / (c_gm + 1.0f)));
      const float y = -0.5f * vn * vn / (c_cp * T0);
      P = ext_addf(ext_of(p0), (p0 + c_pop) * pow1(y, c_gm / (c_gm - 1.0f)));
      Tb = in ? ext_addf(ext_of(T0), T0 * y) : Tc;
      M.x = (p0 + c_pop) * (1.0f + pow1(y, c_gm / (c_gm - 1.0f))) / (c_R * T0 * (1.0f + y)); /* the turbulence below goes by the new density */
    } else {
      P = ext_of(p0 - 0.5f * M.x * vn * vn);
      Tb = in ? ext_of(T0) : Tc;
    }
    B = (float4)(vn * N.x, vn * N.y, vn * N.z, B.w);
  }
  /* turbulence */
  float4 Tt = bT[b];
  if (model) {
    if (in || (kind == K_INLET && C[33] > 0.0f)) {
      const float q2 = fmax(fmax(dot3(B, B), kind == K_POUT || kind == K_PIN ? 0.25f * F[F_UREF] * F[F_UREF] : 0.0f), 1e-12f), nu = M.y / M.x,
                  kb = fmax(1.5f * q2 * bQ[b].y * bQ[b].y, 1e-14f);
      Tt.x = kb;
      Tt.y = model == 1u ? kb / (nu * bQ[b].z) : nu * bQ[b].z;
    } else if (kind != K_INLET) {
      Tt.x = model == 1u ? ext_float(k[i]) : 0.0f;
      Tt.y = model == 2u && kind == K_WALL ? 0.0f : ext_float(e[i]);
    }
  }
  const float ro = RHO(i), mu = MU(i);
  M.x = c_comp > 0.0f ? fmax(ext_float(ext_addf(P, c_pop)), 0.02f * c_pop) / (c_R * ext_float(Tb)) : ro;
  M.y = mu;
  if (kind == K_INLET || (kind == K_FAR && H.z == 255.0f)) B.w = M.x * dot3(B, A);
  else if (kind == K_WALL || kind == K_SYM) B.w = 0.0f;
  /* viscosity and conductivity on the face, with the wall laws */
  float4 W = (float4)(mu + (model ? mut[i] : 0.0f), 0.0f, 0.0f, 0.0f);
  H.x = c_k0 + (model ? mut[i] : 0.0f) / c_Prt;
  if (kind == K_WALL) {
    const float4 d = U - B;
    const float dn = dot3(d, N), y = S / A.w, nu = mu / ro, Pr = mu * c_cp / C[37];
    const float4 q = d - dn * N;
    W.x = mu;
    H.x = c_k0;
    if (slip) W.x = 0.0f;
    else if (model == 0u) W.z = sqrt(mu * sqrt(dot3(d, d)) / y / ro);
    else if (model == 1u) {
      const float Ut = fmax(sqrt(dot3(q, q)), 1e-12f), uu = sst_y(sst, Ut * y / nu) * nu / y, uk = 0.5477225575f * sqrt(fmax(ext_float(k[i]), 0.0f)),
                  ys = y * fmax(uu, uk) / nu, up = sst_u(sst, ys);
      W.x = mu * ys / up;
      W.z = sqrt(W.x * Ut / y / ro);
      if (uu >= uk) W.y = fmax(2.0f / (1.0f + log(sst_u(sst, 1.05f * ys) / up) / 0.04879016417f) - 1.0f, 0.0f);
      Tt.w = ys;
      /* heat: Kader's smooth temperature law */
      const float a = Pr * ys, r = 0.01f * a * a * a * a / (1.0f + 5.0f * Pr * Pr * Pr * ys), c = 3.85f * cbrt(Pr) - 1.3f;
      const float tp = a * exp(-r) + (r > 1e-3f ? (2.12f * log(1.0f + ys) + c * c + 2.12f * log(Pr)) * exp(-1.0f / r) : 0.0f);
      H.x = mu * ys / fmax(tp, 1e-12f);
    } else {
      const float Ut = fmax(sqrt(dot3(q, q)), 1e-12f), E = 9.793f;
      float ut = bW[b].z > 0.0f ? bW[b].z : sqrt(nu * Ut / y);
      for (int m = 0; m < 8; m++) {
        const float up = Ut / ut, ku = fmin(KAPPA * up, 50.0f), ex = exp(ku);
        const float tail = ku < 0.5f ? ku * ku * ku * ku / 24.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f * (1.0f + ku / 7.0f)))
                                     : ex - 1.0f - ku * (1.0f + ku / 2.0f * (1.0f + ku / 3.0f)),
                    slope = ku < 0.5f ? ku * ku * ku / 6.0f * (1.0f + ku / 4.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f))) : ex - 1.0f - ku - ku * ku / 2.0f;
        const float f = up - y * ut / nu + tail / E, df = -up / ut - y / nu - KAPPA * up / ut * slope / E, r = fmax(ut - f / df, 0.3f * ut);
        const int near = fabs(r - ut) < 1e-6f * ut;
        ut = r;
        if (near) break;
      }
      const float yp = y * ut / nu;
      W.x = fmax(mu, ro * ut * ut * y / Ut);
      W.z = ut;
      if (yp > 1.0f) {
        const float up = Ut / ut, ku = fmin(KAPPA * up, 50.0f),
                    slope = ku < 0.5f ? ku * ku * ku / 6.0f * (1.0f + ku / 4.0f * (1.0f + ku / 5.0f * (1.0f + ku / 6.0f))) : exp(ku) - 1.0f - ku - ku * ku / 2.0f;
        W.y = fmax(2.0f / (1.0f + yp / (up * (1.0f + KAPPA * slope / E))) - 1.0f, 0.0f);
      }
      if (yp > 11.225f) {
        const float Pf = 9.24f * (pow(Pr / c_Prt, 0.75f) - 1.0f) * (1.0f + 0.28f * exp(-0.007f * Pr / c_Prt));
        H.x = fmax(H.x, mu * yp / (c_Prt * (log(E * yp) / KAPPA + Pf)));
      }
    }
  }
  bU[b] = B;
  bP[b] = P;
  bTe[b] = Tb;
  bT[b] = Tt;
  bH[b] = H;
  bM[b] = M;
  bW[b] = W;
}

/* ---- flux through open boundaries ---- */
kernel void f_openb(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bQ,
                    global const float4 *bX, global float4 *bU, global const float4 *bT, global ext *bP, global ext *bTe, global const float4 *bH,
                    global float2 *bM, global const ext *u, global const ext *v, global const ext *w, global const ext *p, global const float4 *Gm,
                    global const float4 *D4, global const float *C, const uint nb) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb) return;
  const int i = bo[b], kind = (int)bK[b].w;
  if (!(kind == K_POUT || kind == K_PIN || (kind == K_FAR && bH[b].z != 255.0f))) return;
  const float4 A = bA[b], R = bR[b];
  const float S = R.w, K = D4[i].x * A.w, keep = c_have > 0.0f ? D4[i].z * bT[b].z : 0.0f, slope = dot3(Gm[i], R);
  float f = dot3(vel(u, v, w, i), A) + keep;
  if (kind == K_PIN) { /* the pressure falls as the entering flow speeds up: speed and pressure together */
    const float T0 = bX[b].x, p0 = bQ[b].x, pw = c_gm / (c_gm - 1.0f), base = ext_diff(ext_of(p0), p[i]) - slope,
                lim = c_comp > 0.0f ? 0.999f * sqrt(2.0f * c_cp * T0 * (c_gm - 1.0f) / (c_gm + 1.0f)) : 1e30f;
    float ro = bM[b].x, y = 0.0f, fall = 0.0f, vn = fmax(-lim, fmin(0.0f, bU[b].w / (ro * S)));
    for (int k = 0; k <= 12; k++) {
      const float s = fmin(vn, 0.0f);
      if (c_comp > 0.0f) {
        y = -0.5f * s * s / (c_cp * T0);
        fall = (p0 + c_pop) * pow1(y, pw);
        ro = (p0 + c_pop + fall) / (c_R * T0 * (1.0f + y));
      } else fall = -0.5f * ro * s * s;
      if (k == 12) break;
      const float r = S * vn - f + K * (base + fall), dv = r / (S + K * ro * fabs(vn));
      vn = fmax(-lim, vn - dv);
      if (fabs(dv) < 1e-6f * (fabs(vn) + 1e-9f)) k = 11; /* once more for the values that go with it */
    }
    bP[b] = ext_addf(ext_of(p0), fall);
    bTe[b] = ext_addf(ext_of(T0), T0 * y);
    bM[b].x = ro;
    bU[b].w = ro * vn * S;
    return;
  }
  if (bH[b].z == 2.0f) f -= K * (ext_diff(bP[b], p[i]) - slope);
  bU[b].w = bM[b].x * f;
}
/* change of outward mass flux for a unit rise of the pressure in the cell */
static float out_coef(const int kind, const float D, const float4 A, const float S, const float ro, const float md) {
  const float K = D * A.w;
  return kind == K_PIN ? ro * K / (1.0f + K * fmax(0.0f, -md) / (S * S)) : ro * K;
}

/* ---- pressure correction; in a gas the density follows the pressure, which makes the matrix one-sided ---- */
kernel void f_pmatg(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                    global const int *bp, global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK,
                    global const float4 *bU, global const float4 *bH, global const float2 *bM, global const float4 *D4, global const ext *T,
                    global const ext *md, global const float *rf, global const float *C, global float *a, global float *s, global float *r,
                    global float4 *part, local float4 *t, const uint n, const uint nb_) {
  const uint gid = (uint)get_global_id(0);
  const int i = (int)gid, nb = (int)nb_;
  float4 sums = (float4)(0.0f);
  if (gid < n) {
    const float Di = D4[i].y, tr = c_comp > 0.0f ? 1.0f / (c_R * ext_float(T[i])) : 0.0f;
    ext sum = ext_of(0.0f);
    float q = 0.0f;
    for (ROW(i)) {
      const int e = tp[o];
      a[o] = 0.0f;
      if (e == NONE) continue;
      const int j = col[o], at = e >= 0 ? e : ~e;
      const float x1 = E2[o].w, ro = rf[at];
      float link = -ro * (x1 * Di + (1.0f - x1) * D4[j].y) * E1[o].w;
      sum = ext_add(sum, e >= 0 ? md[at] : ext_mulf(md[at], -1.0f));
      if (c_comp > 0.0f) {
        const float U = out_flux(md, e) / ro, back = c_alp * fmax(-U, 0.0f) / (c_R * ext_float(T[j]));
        link -= back;
        q += c_alp * fmax(U, 0.0f) * tr - back + c_damp * fabs(U) * tr;
      }
      a[o] = link;
    }
    for (BND(i)) {
      const float m = bU[b].w;
      const int kind = (int)bK[b].w;
      sum = ext_addf(sum, m);
      if (kind == K_POUT || kind == K_PIN || kind == K_FAR) {
        if (bH[b].z == 2.0f) q += out_coef(kind, Di, bA[b], bR[b].w, bM[b].x, m);
        else if (bH[b].z == 1.0f) q += c_alp * fmax(0.0f, m / bM[b].x) * tr;
      }
    }
    const float m = ext_float(sum);
    s[i] = q;
    r[i] = -m;
    sums = (float4)(fabs(m), -m, 0.0f, m * m);
  }
  sums = group_sum(sums, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = sums;
}
kernel void f_correctg(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                       global const ext *pc, global const float4 *G, global const float4 *D4, global const ext *T, global const float *rf,
                       global const float *C, global ext *md, global ext *u, global ext *v, global ext *w, global ext *p, const uint n) {
  const uint gid = (uint)get_global_id(0);
  if (gid >= n) return;
  const int i = (int)gid;
  const float Di = D4[i].y;
  const ext c = pc[i];
  for (ROW(i)) {
    if (tp[o] < 0) continue;
    const int j = col[o];
    const float x1 = E2[o].w;
    float d = -rf[o] * (x1 * Di + (1.0f - x1) * D4[j].y) * E1[o].w * ext_diff(pc[j], c);
    if (c_comp > 0.0f) {
      const float U = ext_float(md[o]) / rf[o];
      const int up = U >= 0.0f ? i : j;
      d += c_alp * U * ext_float(pc[up]) / (c_R * ext_float(T[up]));
    }
    md[o] = ext_addf(md[o], d);
  }
  const float4 g = G[i];
  u[i] = ext_addf(u[i], -Di * g.x);
  v[i] = ext_addf(v[i], -Di * g.y);
  w[i] = ext_addf(w[i], -Di * g.z);
  ext dp = ext_mulf(c, c_alp);
  if (c_comp > 0.0f) { /* at most 30% of the absolute pressure, so that a start-up spike cannot empty a cell */
    const float m = 0.3f * ext_float(ext_addf(p[i], c_pop)), x = ext_float(dp);
    if (x > m) dp = ext_of(m);
    else if (x < -m) dp = ext_of(-m);
  }
  p[i] = ext_add(p[i], dp);
}
kernel void f_correctbg(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global float4 *bU,
                        global const float4 *bH, global const float2 *bM, global const ext *pc, global const ext *T, global const float4 *D4,
                        global const float *C, global float4 *part, local float4 *t, const uint nb) {
  const uint b = (uint)get_global_id(0);
  float4 v = (float4)(0.0f);
  if (b < nb) {
    const int kind = (int)bK[b].w, i = bo[b];
    float m = bU[b].w;
    if (kind == K_POUT || kind == K_PIN || kind == K_FAR) {
      if (bH[b].z == 2.0f) m += out_coef(kind, D4[i].y, bA[b], bR[b].w, bM[b].x, m) * ext_float(pc[i]);
      else if (bH[b].z == 1.0f && c_comp > 0.0f) m += c_alp * fmax(0.0f, m / bM[b].x) / (c_R * ext_float(T[i])) * ext_float(pc[i]);
      bU[b].w = m;
    }
    v.x = fmax(-m, 0.0f);
  }
  v = group_sum(v, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = v;
}

/* ---- speed held within what the gas can reach, bound() in solver.js: counts the cells held, and finds the fastest ---- */
static float4 group_best(float4 v, local float4 *t) { /* counts (x) add up, the highest score (y) wins with its place (z) */
  const uint l = (uint)get_local_id(0), n = (uint)get_local_size(0);
  t[l] = v;
  barrier(CLK_LOCAL_MEM_FENCE);
  for (uint k = 1u; k < n; k *= 2u) {
    if (l % (2u * k) == 0u && l + k < n) {
      const float4 a = t[l], b = t[l + k], c = b.y > a.y ? b : a;
      t[l] = (float4)(a.x + b.x, c.y, c.z, 0.0f);
    }
    barrier(CLK_LOCAL_MEM_FENCE);
  }
  return l == 0u ? t[0] : v;
}
kernel void f_bound(global ext *u, global ext *v, global ext *w, global const ext *T, global const float *C, global float4 *part, local float4 *t, const uint n) {
  const uint i = (uint)get_global_id(0);
  float4 b = (float4)(0.0f, -1.0f, 0.0f, 0.0f);
  if (i < n) {
    const float4 U = vel(u, v, w, (int)i);
    const float q = dot3(U, U), top = C[40] * C[40];
    if (q > top || ext_float(T[i]) <= C[41] * 1.000001f) {
      b = (float4)(1.0f, q, (float)i, 0.0f);
      if (q > top) {
        const float k = C[40] / sqrt(q);
        u[i] = ext_mulf(u[i], k);
        v[i] = ext_mulf(v[i], k);
        w[i] = ext_mulf(w[i], k);
      }
    }
  }
  b = group_best(b, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = b;
}
kernel void f_bound2(global const float4 *part, global float4 *F, local float4 *t, const uint ng, const uint slot) {
  float4 b = (float4)(0.0f, -1.0f, 0.0f, 0.0f);
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) {
    const float4 a = part[k], c = a.y > b.y ? a : b;
    b = (float4)(a.x + b.x, c.y, c.z, 0.0f);
  }
  b = group_best(b, t);
  if (get_local_id(0) == 0) F[slot] = b;
}

/* ---- temperature ---- */
/* carried along the walls with the slope of the last iteration, as the thermal add-on takes it */
kernel void f_foot(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *G, global float4 *bH, const uint nb) {
  const uint b = (uint)get_global_id(0);
  if (b < nb) bH[b].w = along(G[bo[b]], bR[b], bA[b]);
}
/* the equation as a residual, into the buffers of the pressure solver */
kernel void f_heat(global const int *sp, global const int *col, global const int *tp, global const float4 *E1, global const float4 *E2,
                   global const float4 *E3, global const float4 *C1, global const int *bp, global const int *bo, global const float4 *bA,
                   global const float4 *bR, global const float4 *bK, global const float4 *bX, global const float4 *bU, global const float4 *bW,
                   global const ext *bTe, global const float4 *bH, global const ext *u, global const ext *v, global const ext *w, global const ext *T,
                   global const float4 *G, global const float4 *Gu, global const float4 *Gv, global const float4 *Gw, global const float *mut,
                   global const float2 *rm, global const float4 *D4, global const ext *md, global const float *C, global float *val, global float *s,
                   global float *rhs, global float4 *part, local float4 *t, const uint n, const uint nb_) {
  const uint gid = (uint)get_global_id(0);
  const int i = (int)gid, nb = (int)nb_;
  float4 sums = (float4)(0.0f);
  if (gid < n) {
    const ext c = T[i];
    const float4 g = G[i], gu = Gu[i], gv = Gv[i], gw = Gw[i], U = vel(u, v, w, i);
    const float ki = c_k0 + mut[i] / c_Prt, mi = MU(i) + mut[i], icp = 1.0f / c_cp, V = C1[i].w;
    float r = 0.0f, off = 0.0f, own = 0.0f;
    for (ROW(i)) {
      const int q = tp[o], j = col[o];
      if (q == NONE) {
        val[o] = 0.0f;
        continue;
      }
      const float4 A = E1[o], a = E2[o], b = E3[o], d = a - b, h = G[j];
      const float m = out_flux(md, q), x1 = a.w, x2 = 1.0f - x1, ga = x1 * ki + x2 * (c_k0 + mut[j] / c_Prt), link = ga * A.w + fmax(-m, 0.0f);
      float z = ga * dot3(x1 * g + x2 * h, A - A.w * d);
      if (C[29] > 0.0f) z -= m * (m >= 0.0f ? dot3(g, a) : dot3(h, b));
      if (c_comp > 0.0f) {
        /* kinetic energy carried, and work of the shear stress */
        const float4 dU = vel_diff(u, v, w, j, i);
        float4 k = (float4)(0.0f);
        if (c_ho > 0.0f) k = m >= 0.0f ? (float4)(dot3(gu, a), dot3(gv, a), dot3(gw, a), 0.0f) : (float4)(dot3(Gu[j], b), dot3(Gv[j], b), dot3(Gw[j], b), 0.0f);
        if (m < 0.0f) k += dU;
        z += icp * ((x1 * mi + x2 * (MU(j) + mut[j])) * A.w * dot3(dU, U + x2 * dU) - 0.5f * m * dot3(k, k + 2.0f * U));
      }
      r += z + link * ext_diff(T[j], c);
      val[o] = -link;
      off += link;
    }
    for (BND(i)) {
      const int kind = (int)bK[b].w;
      const float4 A = bA[b], R = bR[b], H = bH[b], X = bX[b], B = bU[b];
      const float K = H.x * A.w, m = B.w;
      if (kind == K_WALL) {
        if (C[36] > 0.0f) { /* implicit walls of the thermal add-on */
          if (X.w == 1.0f) {
            r += K * (ext_diff(ext_of(X.x), c) - H.w);
            own += K;
          } else if (X.w == 2.0f) {
            const float h = X.y * R.w * icp, q = h > 0.0f ? K * h / (K + h) : 0.0f;
            r += q * (ext_diff(ext_of(X.z), c) - H.w);
            own += q;
          } else r += H.y * R.w * icp;
        } else if (H.z == 1.0f) {
          r += K * (ext_diff(bTe[b], c) - along(g, R, A));
          own += K;
        } else r += H.y * R.w * icp;
        if (c_comp > 0.0f) r += icp * bW[b].x * A.w * dot3(B - U, B); /* a moving wall does work */
      } else {
        const int fixed = kind == K_INLET || kind == K_PIN || (kind == K_FAR && H.z == 255.0f);
        const float d = fixed ? K : 0.0f, q = d + fmax(-m, 0.0f);
        own += q;
        r += q * ext_diff(bTe[b], c);
        if (fixed) r -= d * along(g, R, A);
        if (c_comp > 0.0f && m < 0.0f) r -= 0.5f * icp * m * dot3(B - U, B + U);
      }
    }
    if (C[35] > 0.0f) { /* heat from friction at constant density */
      const float a = gu.y + gv.x, b = gu.z + gw.x, e = gv.z + gw.y;
      r += C[35] * mi * (2.0f * (gu.x * gu.x + gv.y * gv.y + gw.z * gw.z) + a * a + b * b + e * e) * V * icp;
    }
    const float d = off + own, h0 = 1.0f / C[27] - 1.0f, h = c_local > 0.0f ? fmin(h0, fmax(PACE * h0 * D4[i].w / d, PFLOOR)) : h0;
    s[i] = own + d * h;
    rhs[i] = r;
    sums = (float4)(fabs(r), fabs(d * ext_float(c)), 0.0f, r * r);
  }
  sums = group_sum(sums, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = sums;
}
/* the change, for a gas within 0.7 and 1.4 of the last value and above one kelvin */
kernel void f_addh(global const ext *x, global ext *T, global const float *C, const uint n, const float scale) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float was = ext_float(T[i]);
  ext a = ext_add(T[i], ext_mulf(x[i], scale));
  if (c_comp > 0.0f) {
    const float v = ext_float(a);
    if (!(C[36] > 0.0f)) {
      if (!(v > 0.7f * was)) a = ext_of(0.7f * was);
      else if (v > 1.4f * was) a = ext_of(1.4f * was);
    }
    const float least = C[41] > 0.0f ? C[41] : 1.0f;
    if (!(ext_float(a) > least)) a = ext_of(least);
  }
  T[i] = a;
}
/* wall temperatures that go with the new cell temperatures (thermal add-on) */
kernel void f_twall(global const int *bo, global const float4 *bA, global const float4 *bR, global const float4 *bK, global const float4 *bX,
                    global const float4 *bH, global const ext *T, global ext *bTe, global const float *C, const uint nb) {
  const uint b = (uint)get_global_id(0);
  if (b >= nb || (int)bK[b].w != K_WALL) return;
  if (bX[b].w == 1.0f) {
    bTe[b] = ext_of(bX[b].x);
    return;
  }
  const float4 X = bX[b], H = bH[b];
  const float S = bR[b].w, K = H.x * bA[b].w, h = X.w == 2.0f ? X.y * S / c_cp : 0.0f;
  const ext t = ext_addf(T[bo[b]], H.w);
  if (!(K + h > 0.0f)) bTe[b] = T[bo[b]];
  else if (X.w == 2.0f) bTe[b] = ext_addf(t, h * ext_diff(ext_of(X.z), t) / (K + h));
  else bTe[b] = ext_addf(t, H.y * S / c_cp / K);
}
#endif
