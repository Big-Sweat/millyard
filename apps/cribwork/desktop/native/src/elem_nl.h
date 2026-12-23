/* Solids with large strain, yielding or rubber: "Nonlinear material points" and solidNL in js/elements.js, for three dimensions. Shape gradients are made for
   four elements at a time, the rest one element after the other because each may take another path. Included by elem_impl.h */
namespace cw {
namespace {
enum { PS = 14, MU = 75 };
const int VI[9] = {0, 3, 5, 3, 1, 4, 5, 4, 2}, PA[6] = {0, 1, 2, 0, 1, 0}, PB[6] = {0, 1, 2, 1, 2, 2};
struct Point {
  double TAU[6], CC[36], EE[6], TL[6], DL[36], EL[6], EPL[6], BTL[6], QL[6], QM[36], NV[9], X3[3], V3[9], LM[3], GG[6], DLG[36], NN[6]; double PEQ = 0, HEFF = 0, DBK = 0, kP = 0, kQ = 0, kU = 0, kV = 0;

  /* eigenvalues X3 and unit eigenvectors (rows of V3) of a symmetric 3x3, cyclic Jacobi */
  void eig3(double a, double b, double c, double d, double e, double f) {
    double *v = V3; for (int i = 0; i < 9; i++) v[i] = i % 4 == 0; const double tol = 1e-34 * (a * a + b * b + c * c + 2 * (d * d + e * e + f * f));
    auto angle = [](double h, double &t, double &k, double &s) { t = (h >= 0 ? 1 : -1) / (std::fabs(h) + std::sqrt(h * h + 1)); k = 1 / std::sqrt(t * t + 1); s = t * k; };
    auto turn = [](double &x, double &y, double k, double s) { const double q = x; x = k * q - s * y; y = s * q + k * y; };
    for (int it = 0; it < 30; it++) {
      if (d * d + e * e + f * f <= tol) break;
      double t, k, s;
      if (d != 0) { angle((b - a) / (2 * d), t, k, s); a -= t * d; b += t * d; d = 0; turn(f, e, k, s); for (int i = 0; i < 3; i++) turn(v[i], v[3 + i], k, s); }
      if (f != 0) { angle((c - a) / (2 * f), t, k, s); a -= t * f; c += t * f; f = 0; turn(d, e, k, s); for (int i = 0; i < 3; i++) turn(v[i], v[6 + i], k, s); }
      if (e != 0) { angle((c - b) / (2 * e), t, k, s); b -= t * e; c += t * e; e = 0; turn(d, f, k, s); for (int i = 0; i < 3; i++) turn(v[3 + i], v[6 + i], k, s); }
    }
    X3[0] = a; X3[1] = b; X3[2] = c;
  }
  /* divided differences of 1/2 ln x, safe for equal arguments */
  static double dd1(double x, double y) { const double m = (x + y) / 2, u = (x - y) / (x + y); if (std::fabs(u) < 0.05) { const double q = u * u; return ((1 + q * (1. / 3 + q * (1. / 5 + q * (1. / 7 + q * (1. / 9 + q / 11))))) * 0.5) / m; } return (0.5 * std::log(x / y)) / (x - y); }
  static double dd2(double x, double y, double z) {
    const double lo = std::min(x, std::min(y, z)), hi = std::max(x, std::max(y, z)), m = (x + y + z) / 3;
    if (hi - lo < 0.1 * m) { const double a = (x - m) / m, b = (y - m) / m, c = (z - m) / m; const int n = hi - lo < 1e-3 * m ? 6 : 13; double s = 0, ha = 1, hb = 1, hc = 1, sg = -0.5; for (int k = 2; k < n; k++) { s += (sg / k) * hc; ha *= a; hb = b * hb + ha; hc = c * hc + hb; sg = -sg; } return s / (m * m); }
    return (dd1(hi, x + y + z - hi - lo) - dd1(lo, x + y + z - hi - lo)) / (hi - lo);
  }
  double curveAt(const Law &c, double p) { int i = 0; while (i + 1 < c.np && p >= c.pe[i + 1]) i++; HEFF = c.ph[i]; return c.ps[i] + c.ph[i] * (p - c.pe[i]); }
  static double curveInv(const Law &c, double s) { int i = 0; while (i + 1 < c.np && s >= c.ps[i + 1]) i++; return c.ph[i] > 0 ? c.pe[i] + (s - c.ps[i]) / c.ph[i] : c.pe[i]; }
  void kinStart(const Law &c, double b, double bmax) { const double s0 = c.ps[0]; bmax = std::max(bmax, std::fabs(b)); kQ = curveInv(c, s0 + bmax); kP = b >= bmax * (1 - 1e-12) ? kQ : std::min(kQ, curveInv(c, s0 + (b + bmax) / 2)); kU = curveAt(c, kP); kV = curveAt(c, kQ); }
  double kinGrow(const Law &c, double dp) { const double d1 = 2 * (kQ - kP); if (dp < d1) return 2 * (curveAt(c, kP + dp / 2) - kU); return 2 * (kV - kU) + curveAt(c, kQ + dp - d1) - kV; }
  double plasticStep(const Law &c, double q, double G3, double p0) {
    const double s0 = c.ps[0]; double lo = 0, hi = (q - (c.kin || c.soft ? 0 : curveAt(c, p0))) / G3, dp = 0;
    for (int it = 0; it < 60; it++) {
      const double h = c.kin ? s0 + kinGrow(c, dp) : curveAt(c, p0 + dp), r = q - G3 * dp - h; if (std::fabs(r) <= 1e-14 * q) break;
      if (r > 0) lo = dp; else hi = dp;
      double nx = dp + r / (G3 + HEFF); if (!(nx > lo && nx < hi)) nx = r > 0 && nx >= hi ? hi : (lo + hi) / 2;
      if (nx == dp) break;
      dp = nx;
    }
    if (c.kin) DBK = kinGrow(c, dp);
    return dp;
  }
  void isotropic(double diag, double off, double shear) { std::fill(DL, DL + 36, 0.0); DL[0] = DL[7] = DL[14] = diag; DL[1] = DL[2] = DL[6] = DL[8] = DL[12] = DL[13] = off; DL[21] = DL[28] = DL[35] = shear; }
  /* J2 with isotropic elasticity on EL; EPL and BTL are updated in place; returns the plastic strain increment */
  double j2(const Law &c, double K, double G2m, double p0, double bmax) {
    const double G3 = 1.5 * G2m, *e = EL; double *ep = EPL, *bt = BTL, n[6]; const double a = e[0] - ep[0], b = e[1] - ep[1], d = e[2] - ep[2], xy = 0.5 * (e[3] - ep[3]), yz = 0.5 * (e[4] - ep[4]), xz = 0.5 * (e[5] - ep[5]), tr = a + b + d, m = tr / 3;
    TL[0] = G2m * (a - m); TL[1] = G2m * (b - m); TL[2] = G2m * (d - m); TL[3] = G2m * xy; TL[4] = G2m * yz; TL[5] = G2m * xz;
    for (int i = 0; i < 6; i++) n[i] = TL[i] - (c.kin ? bt[i] : 0);
    const double nn = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2] + 2 * (n[3] * n[3] + n[4] * n[4] + n[5] * n[5])), q = std::sqrt(1.5) * nn, sy = c.kin ? c.ps[0] : curveAt(c, p0), pr = K * tr; double th = 1, tb = 0, dp = 0;
    if (q > sy * (1 + 1e-10)) {
      for (double &v : n) v /= nn;
      if (c.kin) { const double b0 = std::sqrt(1.5 * (bt[0] * bt[0] + bt[1] * bt[1] + bt[2] * bt[2] + 2 * (bt[3] * bt[3] + bt[4] * bt[4] + bt[5] * bt[5]))), along = n[0] * bt[0] + n[1] * bt[1] + n[2] * bt[2] + 2 * (n[3] * bt[3] + n[4] * bt[4] + n[5] * bt[5]); kinStart(c, along < 0 ? -b0 : b0, bmax); }
      dp = plasticStep(c, q, G3, p0); const double g = std::sqrt(1.5) * dp, k = G2m * g;
      for (int i = 0; i < 6; i++) { TL[i] -= k * n[i]; ep[i] += (i > 2 ? 2 * g : g) * n[i]; }
      if (c.kin) { const double f = std::sqrt(2. / 3) * DBK; for (int i = 0; i < 6; i++) bt[i] += f * n[i]; }
      th = 1 - (G3 * dp) / q; tb = G3 / (G3 + HEFF) - (1 - th);
    }
    TL[0] += pr; TL[1] += pr; TL[2] += pr; const double u = G2m * th, v = K - u / 3, w = G2m * tb; isotropic(v + u, v, u / 2);
    if (w != 0) for (int i = 0; i < 6; i++) for (int j = 0; j < 6; j++) DL[6 * i + j] -= w * n[i] * n[j];
    return dp;
  }
  void elastic(double K, double G2m) { const double l = K - G2m / 3, t = l * (EL[0] + EL[1] + EL[2]); for (int i = 0; i < 3; i++) { TL[i] = t + G2m * EL[i]; TL[3 + i] = 0.5 * G2m * EL[3 + i]; } isotropic(l + G2m, l, G2m / 2); }
  static void linear6(const double *D, const double *e, double *t) { for (int i = 0; i < 6; i++) { double s = 0; for (int j = 0; j < 6; j++) s += D[6 * i + j] * e[j]; t[i] = s; } }
  static void turnTo(const double *R, const double *v, double *out, double f) {
    const double xx = v[0], yy = v[1], zz = v[2], xy = v[3] / f, yz = v[4] / f, xz = v[5] / f; double T[9];
    for (int a = 0; a < 3; a++) { const double p = R[3 * a], q = R[3 * a + 1], r = R[3 * a + 2]; T[3 * a] = xx * p + xy * q + xz * r; T[3 * a + 1] = xy * p + yy * q + yz * r; T[3 * a + 2] = xz * p + yz * q + zz * r; }
    for (int i = 0; i < 6; i++) { const double *a = T + 3 * PA[i], *b = R + 3 * PB[i]; out[i] = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * (i > 2 ? f : 1); }
  }
  static void turnBack(const double *R, const double *v, double *out, double f) {
    const double xx = v[0], yy = v[1], zz = v[2], xy = v[3] / f, yz = v[4] / f, xz = v[5] / f; double T[9];
    for (int i = 0; i < 3; i++) { const double p = R[i], q = R[3 + i], r = R[6 + i]; T[3 * i] = xx * p + xy * q + xz * r; T[3 * i + 1] = xy * p + yy * q + yz * r; T[3 * i + 2] = xz * p + yz * q + zz * r; }
    for (int i = 0; i < 6; i++) { const double *a = T + 3 * PA[i]; const int b = PB[i]; out[i] = (a[0] * R[b] + a[1] * R[3 + b] + a[2] * R[6 + b]) * (i > 2 ? f : 1); }
  }
  void strainTurn(const double *R) {
    for (int i = 0; i < 6; i++) { const double *a = R + 3 * PA[i], *b = R + 3 * PB[i], f = i > 2 ? 2 : 1, h = i > 2 ? 1 : 0.5; double *o = QM + 6 * i; o[0] = f * a[0] * b[0]; o[1] = f * a[1] * b[1]; o[2] = f * a[2] * b[2]; o[3] = h * (a[0] * b[1] + a[1] * b[0]); o[4] = h * (a[1] * b[2] + a[2] * b[1]); o[5] = h * (a[0] * b[2] + a[2] * b[0]); }
  }
  void congruence(const double *C, double *out) const { /* QM' C QM */
    double Q[36]; for (int i = 0; i < 6; i++) for (int j = 0; j < 6; j++) { double s = 0; for (int k = 0; k < 6; k++) s += C[6 * i + k] * QM[6 * k + j]; Q[6 * i + j] = s; }
    for (int i = 0; i < 6; i++) for (int j = 0; j <= i; j++) { double s = 0; for (int k = 0; k < 6; k++) s += QM[6 * k + i] * Q[6 * k + j]; out[6 * i + j] = out[6 * j + i] = s; }
  }
  double backSize() const { double n = 0; for (int k = 0; k < 6; k++) n += BTL[k] * BTL[k] * (k > 2 ? 2 : 1); return std::sqrt(1.5 * n); }

  /* A: displacement gradient, ft: factor on the deformation from volume averaging (a shift of the mean strain when small), eth: free thermal strain, s0, s1: history in and out (s1 may be null) */
  bool at(const Law &c, const double *A, double ft, double eth, const double *s0, double *s1, bool large) {
    if (c.model == 3) return rubber(c, A, ft, eth);
    const double G2m = 2 * c.G, K = c.K; PEQ = 0;
    if (!large) {
      const double t = ft - eth; EL[0] = A[0] + t; EL[1] = A[4] + t; EL[2] = A[8] + t; EL[3] = A[1] + A[3]; EL[4] = A[5] + A[7]; EL[5] = A[2] + A[6];
      if (c.model == 1) {
        for (int k = 0; k < 6; k++) { EPL[k] = s0[k]; BTL[k] = s0[6 + k]; }
        const double p0 = s0[12], bm = s0[13], dp = j2(c, K, G2m, p0, bm); PEQ = p0 + dp;
        if (s1) { for (int k = 0; k < 6; k++) { s1[k] = EPL[k]; s1[6 + k] = BTL[k]; } s1[12] = PEQ; s1[13] = c.kin ? std::max(bm, backSize()) : 0; }
        std::copy(TL, TL + 6, TAU); std::copy(DL, DL + 36, CC);
      } else if (c.model == 2) { linear6(c.D, EL, TAU); std::copy(c.D, c.D + 36, CC); } else { elastic(K, G2m); std::copy(TL, TL + 6, TAU); std::copy(DL, DL + 36, CC); }
      std::copy(EL, EL + 6, EE); return true;
    }
    const double r2 = ft * ft, q = r2 - 1, a = A[0], b = A[1], d = A[2], e = A[3], f = A[4], g = A[5], h = A[6], k = A[7], l = A[8];
    eig3(r2 * (2 * a + a * a + e * e + h * h) + q, r2 * (2 * f + b * b + f * f + k * k) + q, r2 * (2 * l + d * d + g * g + l * l) + q, r2 * (b + e + a * b + e * f + h * k), r2 * (g + k + b * d + f * g + k * l), r2 * (d + h + a * d + e * g + h * l));
    for (int n = 0; n < 3; n++) { if (!(X3[n] > -0.9999)) return false; EL[n] = 0.5 * std::log1p(X3[n]) - eth; X3[n] += 1; LM[n] = std::sqrt(X3[n]); EL[3 + n] = 0; }
    std::copy(EL, EL + 6, EE); bool full = false; /* is the stress more than diagonal in these axes? */
    if (c.model == 1) {
      bool any = false; for (int n = 0; n < 12; n++) if (s0[n] != 0) { any = true; break; }
      if (any) { turnTo(V3, s0, EPL, 2); turnTo(V3, s0 + 6, BTL, 1); full = true; } else for (int n = 0; n < 6; n++) EPL[n] = BTL[n] = 0;
      const double p0 = s0[12], bm = s0[13], dp = j2(c, K, G2m, p0, bm); PEQ = p0 + dp;
      if (s1) {
        if (dp > 0) { turnBack(V3, EPL, s1, 2); if (c.kin) { turnBack(V3, BTL, s1 + 6, 1); s1[13] = std::max(bm, backSize()); } else for (int n = 6; n < 14; n++) if (n != 12) s1[n] = 0; } else for (int n = 0; n < 14; n++) s1[n] = s0[n];
        s1[12] = PEQ;
      }
    } else if (c.model == 2) {
      turnBack(V3, EL, QL, 2); linear6(c.D, QL, TAU); turnTo(V3, TAU, TL, 1); full = true; for (int n = 0; n < 3; n++) for (int m = 0; m < 3; m++) NV[3 * n + m] = V3[3 * m + n]; strainTurn(NV); congruence(c.D, DL);
    } else elastic(K, G2m);
    /* carry to the current shape: exact first and second derivatives of the logarithm */
    for (int n = 0; n < 6; n++) { const int u = PA[n], v = PB[n]; GG[n] = 2 * (u == v ? 0.5 / X3[u] : dd1(X3[u], X3[v])) * LM[u] * LM[v]; }
    for (int n = 0; n < 6; n++) { QL[n] = GG[n] * TL[n]; for (int m = 0; m < 6; m++) DLG[6 * n + m] = GG[n] * DL[6 * n + m] * GG[m]; }
    for (int u = 0; u < 3; u++) for (int v = 0; v <= u; v++) {
      const double t = TL[VI[3 * u + v]]; if (t == 0 || (u != v && !full)) continue;
      for (int w = 0; w < 3; w++) { const double m = (u == v ? 1 : 2) * 4 * t * dd2(X3[u], X3[w], X3[v]) * LM[u] * LM[v] * X3[w] * (u == w ? 1 : 0.5) * (v == w ? 1 : 0.5); const int x = VI[3 * u + w], y = VI[3 * w + v]; DLG[6 * x + y] += m; DLG[6 * y + x] += m; }
    }
    for (int n = 0; n < 3; n++) { const double x = V3[3 * n], y = V3[3 * n + 1], z = V3[3 * n + 2], s = ft / LM[n]; NV[3 * n] = s * (x + a * x + b * y + d * z); NV[3 * n + 1] = s * (y + e * x + f * y + g * z); NV[3 * n + 2] = s * (z + h * x + k * y + l * z); }
    double E2[6]; std::copy(EE, EE + 6, E2); turnBack(NV, QL, TAU, 1); turnBack(NV, E2, EE, 2); strainTurn(NV); congruence(DLG, CC);
    return true;
  }
  /* rubber in principal stretches of the left stretch tensor */
  bool rubber(const Law &c, const double *A, double ft, double eth) {
    const double a = 1 + A[0], b = A[1], d = A[2], e = A[3], f = 1 + A[4], g = A[5], h = A[6], k = A[7], l = 1 + A[8], sc = ft * std::exp(-eth), r2 = sc * sc, J = sc * sc * sc * (a * (f * l - g * k) - b * (e * l - g * h) + d * (e * k - f * h)); PEQ = 0; if (!(J > 1e-6)) return false;
    eig3(r2 * (a * a + b * b + d * d), r2 * (e * e + f * f + g * g), r2 * (h * h + k * k + l * l), r2 * (a * e + b * f + d * g), r2 * (e * h + f * k + g * l), r2 * (a * h + b * k + d * l));
    const double v = std::pow(J, -2. / 3), X[3] = {v * X3[0], v * X3[1], v * X3[2]}; if (!(std::min(X[0], std::min(X[1], X[2])) > 0)) return false;
    double g01, g12, g02, BE[3], H[9]; /* (stress difference)/(stretch squared difference), exact also when equal */
    if (c.ogden) {
      const double p = c.a1 / 2, m = c.mu1; auto pd = [&](double x, double y) { const double u = std::log(x / y); return std::fabs(u) < 1e-9 ? p * std::pow(y, p - 1) : (std::pow(y, p - 1) * std::expm1(p * u)) / std::expm1(u); };
      for (int i = 0; i < 3; i++) { BE[i] = m * std::pow(X[i], p); for (int j = 0; j < 3; j++) H[3 * i + j] = i == j ? c.a1 * BE[i] : 0; }
      g01 = m * pd(X[0], X[1]); g12 = m * pd(X[1], X[2]); g02 = m * pd(X[0], X[2]);
    } else {
      const double *C = c.C, I1 = X[0] + X[1] + X[2], I2 = 1 / X[0] + 1 / X[1] + 1 / X[2], p = I1 - 3, q = I2 - 3, W1 = C[0] + 2 * C[2] * p + C[3] * q + 3 * c.C30 * p * p, W2 = C[1] + C[3] * p + 2 * C[4] * q, W11 = 2 * C[2] + 6 * c.C30 * p, W12 = C[3], W22 = 2 * C[4];
      for (int i = 0; i < 3; i++) { const double x = X[i]; BE[i] = 2 * x * (W1 + W2 * (I1 - x)); for (int j = 0; j < 3; j++) { const double y = X[j], z = I1 - y; H[3 * i + j] = 4 * y * x * (W11 + W12 * z + (W12 + W22 * z) * (I1 - x) + (i == j ? 0 : W2)) + (i == j ? 2 * BE[i] : 0); } }
      g01 = 2 * (W1 + W2 * X[2]); g12 = 2 * (W1 + W2 * X[0]); g02 = 2 * (W1 + W2 * X[1]);
    }
    const double m = (BE[0] + BE[1] + BE[2]) / 3, pr = c.Kb * J * (J - 1), kp = c.Kb * J * (2 * J - 1); double sum = 0, rs[3] = {0, 0, 0}; for (int i = 0; i < 3; i++) { for (int j = 0; j < 3; j++) rs[i] += H[3 * i + j]; sum += rs[i]; }
    std::fill(DLG, DLG + 36, 0.0); QL[3] = QL[4] = QL[5] = 0;
    for (int i = 0; i < 3; i++) { QL[i] = BE[i] - m + pr; for (int j = 0; j < 3; j++) DLG[6 * i + j] = H[3 * i + j] - (rs[i] + rs[j]) / 3 + sum / 9 + kp - (i == j ? 2 * QL[i] : 0); }
    DLG[21] = X[0] * g01 - QL[0]; DLG[28] = X[1] * g12 - QL[1]; DLG[35] = X[0] * g02 - QL[0];
    double E2[6]; for (int i = 0; i < 3; i++) { E2[i] = 0.5 * std::log(X3[i]); E2[3 + i] = 0; }
    turnBack(V3, QL, TAU, 1); turnBack(V3, E2, EE, 2); strainTurn(V3); congruence(DLG, CC); return true;
  }
};

/* one element */
struct Solid {
  Point P; int n = 0, ng = 0, na = 0, vol = 0; double keep = 0; bool large = false; const Law *law = nullptr;
  double G[3 * MAXG * MAXN], GS[3 * MAXG * MAXN], W[MAXG], TA[6 * MAXG], CA[36 * MAXG], EA[6 * MAXG], JP[MAXG], TH[MAXG], QH[MAXG], AG[9 * MAXG], PG[MAXG], HOT[MAXG], PH[4 * MAXG], PV[4 * MU], ZB[4 * MU], VB[4], CP[16], UA[MU], FA[MU], MF[9], KK[MU * MU];

  /* strains, stresses and tangents at all points for the unknowns in UA */
  bool points(const double *s0, double *s1) {
    for (int g = 0; g < ng; g++) {
      double D[9] = {0}; for (int a = 0; a < n; a++) { const double *p = G + 3 * (a * ng + g), *u = UA + 3 * a; for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) D[3 * i + j] += u[i] * p[j]; }
      std::copy(D, D + 9, AG + 9 * g);
      if (!large) { JP[g] = D[0] + D[4] + D[8]; for (int a = 0, p = 3 * g; a < n; a++, p += 3 * ng) { GS[p] = G[p]; GS[p + 1] = G[p + 1]; GS[p + 2] = G[p + 2]; } continue; }
      const double a = 1 + D[0], b = D[1], d = D[2], e = D[3], f = 1 + D[4], h = D[5], k = D[6], l = D[7], m = 1 + D[8], A = f * m - h * l, B = h * k - e * m, C = e * l - f * k, J = a * A + b * B + d * C; if (!(J > 1e-6)) return false;
      JP[g] = J; const double v = 1 / J, i0 = A * v, i1 = (d * l - b * m) * v, i2 = (b * h - d * f) * v, i3 = B * v, i4 = (a * m - d * k) * v, i5 = (d * e - a * h) * v, i6 = C * v, i7 = (b * k - a * l) * v, i8 = (a * f - b * e) * v;
      for (int q = 0, p = 3 * g; q < n; q++, p += 3 * ng) { const double x = G[p], y = G[p + 1], z = G[p + 2]; GS[p] = i0 * x + i3 * y + i6 * z; GS[p + 1] = i1 * x + i4 * y + i7 * z; GS[p + 2] = i2 * x + i5 * y + i8 * z; }
    }
    for (int k = 0; k < vol; k++) { double s = 0; for (int g = 0; g < ng; g++) s += W[g] * PH[k * ng + g] * JP[g]; VB[k] = s; }
    for (int g = 0; g < ng; g++) {
      double t = JP[g], ft = large ? 1 : 0;
      if (vol) { t = 0; for (int k = 0; k < vol; k++) t += PH[k * ng + g] * VB[k]; t = (1 - keep) * t + keep * JP[g]; if (large) { if (!(t > 1e-6)) return false; ft = std::cbrt(t / JP[g]); } else ft = (t - JP[g]) / 3; }
      TH[g] = t; if (!P.at(*law, AG + 9 * g, ft, HOT[g], s0 + g * PS, s1 ? s1 + g * PS : nullptr, large)) return false;
      PG[g] = P.PEQ; std::copy(P.TAU, P.TAU + 6, TA + 6 * g); std::copy(P.CC, P.CC + 36, CA + 36 * g); std::copy(P.EE, P.EE + 6, EA + 6 * g);
    }
    return true;
  }
  double trace(int g) const { return TA[6 * g] + TA[6 * g + 1] + TA[6 * g + 2]; }
  void force() {
    std::fill(FA, FA + 3 * n, 0.0);
    if (vol) {
      for (int k = 0; k < vol; k++) { double s = 0; for (int g = 0; g < ng; g++) s += (W[g] * PH[k * ng + g] * trace(g)) / (3 * (large ? TH[g] : 1)); VB[k] = s; }
      for (int g = 0; g < ng; g++) { double s = 0; for (int k = 0; k < vol; k++) s += PH[k * ng + g] * VB[k]; QH[g] = W[g] * ((1 - keep) * s + (keep * trace(g)) / (3 * (large ? TH[g] : 1))) * (large ? JP[g] : 1); }
    }
    for (int g = 0; g < ng; g++) {
      const double w = W[g], *T = TA + 6 * g, p = vol ? QH[g] - (w * trace(g)) / 3 : 0, a = w * T[0] + p, b = w * T[1] + p, d = w * T[2] + p, e = w * T[3], f = w * T[4], h = w * T[5];
      for (int q = 0, r = 3 * g; q < n; q++, r += 3 * ng) { const double x = GS[r], y = GS[r + 1], z = GS[r + 2]; FA[3 * q] += a * x + e * y + h * z; FA[3 * q + 1] += e * x + b * y + f * z; FA[3 * q + 2] += h * x + f * y + d * z; }
    }
  }
  /* tangent, lower triangle in KK (rows of 3n), for the unknowns of nodes n0 and up */
  void tangent(int n0) {
    const int N = 3 * n, m = N, st = 3 * ng; double *K = KK; for (int i = 3 * n0; i < N; i++) std::fill(K + i * m + 3 * n0, K + i * m + i + 1, 0.0);
    if (vol) {
      std::fill(ZB, ZB + 4 * MU, 0.0); std::fill(CP, CP + 16, 0.0);
      for (int k = 0; k < vol; k++) for (int a = 0; a < n; a++) { double x = 0, y = 0, z = 0; for (int g = 0, r = 3 * a * ng; g < ng; g++, r += 3) { const double f = PH[k * ng + g] * W[g] * (large ? JP[g] : 1); x += f * GS[r]; y += f * GS[r + 1]; z += f * GS[r + 2]; } double *d = PV + MU * k + 3 * a; d[0] = x; d[1] = y; d[2] = z; }
    }
    for (int g = 0; g < ng; g++) {
      const double w = W[g], *C = CA + 36 * g, *T = TA + 6 * g; double hh = 0, H[36];
      if (!vol) for (int i = 0; i < 36; i++) H[i] = w * C[i];
      else {
        const double p = large ? trace(g) / 3 : 0, r = keep * (large ? JP[g] / TH[g] : 1), rho = 1 - r, th = large ? TH[g] : 1; double M = 0, Y[6]; for (int i = 0; i < 6; i++) { Y[i] = C[i] + C[6 + i] + C[12 + i] + (large ? 2 * T[i] : 0); if (i < 3) M += Y[i]; }
        const double q = large ? QH[g] : 0, f = (M * rho * rho) / 9 - p * r * r + q / w;
        for (int i = 0; i < 6; i++) for (int j = 0; j < 6; j++) H[6 * i + j] = w * (C[6 * i + j] - (rho / 3) * ((i < 3 ? Y[j] : 0) + (j < 3 ? Y[i] : 0)) + (i < 3 && j < 3 ? f : 0));
        hh = w * p - q; const double s = 1 - keep, sh = (M * rho) / 9 + p * r, z0 = Y[0] / 3 - sh, z1 = Y[1] / 3 - sh, z2 = Y[2] / 3 - sh, z3 = Y[3] / 3, z4 = Y[4] / 3, z5 = Y[5] / 3;
        for (int k = 0; k < vol; k++) {
          const double u = (w * s * PH[k * ng + g]) / th; double *o = ZB + MU * k;
          for (int a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += st) { const double x = GS[e], y = GS[e + 1], z = GS[e + 2]; o[3 * a] += u * (z0 * x + z3 * y + z5 * z); o[3 * a + 1] += u * (z3 * x + z1 * y + z4 * z); o[3 * a + 2] += u * (z5 * x + z4 * y + z2 * z); }
          for (int l = 0; l <= k; l++) CP[4 * k + l] += (u * s * PH[l * ng + g] * (M / 9 - p)) / th;
        }
      }
      double s[6]; for (int i = 0; i < 6; i++) s[i] = large ? w * T[i] : 0;
      for (int a = n0, e = 3 * (n0 * ng + g); a < n; a++, e += st) {
        const double x = GS[e], y = GS[e + 1], z = GS[e + 2]; double p[6], q[6], r[6]; /* the law times the columns of B for this node */
        for (int i = 0; i < 6; i++) { const double *h = H + 6 * i; p[i] = h[0] * x + h[3] * y + h[5] * z; q[i] = h[3] * x + h[1] * y + h[4] * z; r[i] = h[5] * x + h[4] * y + h[2] * z; }
        const double t0 = s[0] * x + s[3] * y + s[5] * z, t1 = s[3] * x + s[1] * y + s[4] * z, t2 = s[5] * x + s[4] * y + s[2] * z, hx = hh * x, hy = hh * y, hz = hh * z; double *k0 = K + 3 * a * m, *k1 = k0 + m, *k2 = k1 + m;
        for (int b = n0, f = 3 * (n0 * ng + g); b <= a; b++, f += st) {
          const double u = GS[f], v = GS[f + 1], c = GS[f + 2], t = t0 * u + t1 * v + t2 * c; const int i = 3 * b;
          k0[i] += p[0] * u + p[3] * v + p[5] * c + t + hx * u; k0[i + 1] += p[3] * u + p[1] * v + p[4] * c + hy * u; k0[i + 2] += p[5] * u + p[4] * v + p[2] * c + hz * u;
          k1[i] += q[0] * u + q[3] * v + q[5] * c + hx * v; k1[i + 1] += q[3] * u + q[1] * v + q[4] * c + t + hy * v; k1[i + 2] += q[5] * u + q[4] * v + q[2] * c + hz * v;
          k2[i] += r[0] * u + r[3] * v + r[5] * c + hx * c; k2[i + 1] += r[3] * u + r[1] * v + r[4] * c + hy * c; k2[i + 2] += r[5] * u + r[4] * v + r[2] * c + t + hz * c;
        }
      }
    }
    for (int k = 0; k < vol; k++) { const double *o = PV + MU * k, *z = ZB + MU * k; for (int i = 3 * n0; i < N; i++) { double e = 0; for (int l = 0; l < vol; l++) e += (l <= k ? CP[4 * k + l] : CP[4 * l + k]) * PV[MU * l + i]; const double u = o[i], v = z[i] + e; double *r = K + i * m; for (int j = 3 * n0; j <= i; j++) r[j] += u * z[j] + v * o[j]; } }
  }
  double strength() const { double sc = 0; for (int g = 0; g < ng; g++) { double t = 0; for (int i = 0; i < 6; i++) t = std::max(t, std::fabs(TA[6 * g + i])); sc += W[g] * t; } return sc; }
  /* finds the internal unknowns UA[N0 ..]: Newton with a line search, because yielding makes the residual kink */
  bool settle(int N0, double len, const double *s0, double *s1) {
    const int N = 3 * n; double A0[9], DIR[9], step = 0, lo = 0, hi = 0, g0 = 0, glo = 0, ghi = 0; auto eval = [&] { if (!points(s0, s1)) return false; force(); return true; };
    for (int it = 0, tries = 0; it < 30;) {
      const bool fine = eval(); if (!fine && !it) return false;
      if (it && tries < 12) {
        double g = 0; if (fine) for (int i = 0; i < na; i++) g += FA[N0 + i] * DIR[i];
        if (!fine || g > 0.5 * -g0) { tries++; hi = step; ghi = g; double q = fine && ghi > glo ? lo + ((hi - lo) * -glo) / (ghi - glo) : (lo + hi) / 2; q = std::max(lo + 0.1 * (hi - lo), std::min(hi - 0.1 * (hi - lo), q)); step = q; for (int i = 0; i < na; i++) UA[N0 + i] = A0[i] + step * DIR[i]; continue; }
        if (g < 0.8 * g0 && hi != 0) { tries++; lo = step; glo = g; step = (lo + hi) / 2; for (int i = 0; i < na; i++) UA[N0 + i] = A0[i] + step * DIR[i]; continue; }
      } else if (!fine) return false;
      double r = 0; for (int i = N0; i < N; i++) r = std::max(r, std::fabs(FA[i]));
      const double sc = strength(); tangent(N0 / 3); if (r <= 1e-11 * (sc / len) || r <= 1e-15 * len * KK[N0 * N + N0]) return true;
      for (int i = 0; i < na; i++) DIR[i] = -FA[N0 + i];
      for (int p = N0; p < N; p++) { const double d = KK[p * N + p]; if (!(std::fabs(d) > 0)) return false; for (int i = p + 1; i < N; i++) { const double l = KK[i * N + p] / d; DIR[i - N0] -= l * DIR[p - N0]; for (int j = p + 1; j <= i; j++) KK[i * N + j] -= l * KK[j * N + p]; } }
      for (int p = N - 1; p >= N0; p--) { double s = DIR[p - N0]; for (int i = p + 1; i < N; i++) s -= KK[i * N + p] * DIR[i - N0]; DIR[p - N0] = s / KK[p * N + p]; }
      double big = 0; bool moved = false; for (int i = 0; i < na; i++) big = std::max(big, std::fabs(DIR[i])); step = big > 0.2 * len ? (0.2 * len) / big : 1; g0 = 0;
      for (int i = 0; i < na; i++) { const double u = UA[N0 + i]; A0[i] = u; g0 += FA[N0 + i] * DIR[i]; UA[N0 + i] = u + step * DIR[i]; if (UA[N0 + i] != u) moved = true; }
      it++; tries = 0; lo = hi = 0; glo = g0; if (!moved || (it > 12 && r <= 1e-9 * (sc / len))) return eval();
    }
    return false;
  }
  /* full solve of an element whose nodes' movement is in UA; at = where the modes sit in the history */
  bool solve(const double *s0, double *s1, int at) {
    if (!na) { if (!points(s0, s1)) return false; force(); return true; }
    const int N0 = 3 * n - na; double V = 0; for (int g = 0; g < ng; g++) V += W[g];
    /* modes are kept relative to the mean deformation, so they start right after any rotation */
    for (int i = 0; i < 9; i++) MF[i] = i % 4 == 0;
    if (large) for (int a = 0; a < N0 / 3; a++) for (int j = 0; j < 3; j++) { double m = 0; for (int g = 0, r = 3 * a * ng + j; g < ng; g++, r += 3) m += W[g] * G[r]; m /= V; for (int i = 0; i < 3; i++) MF[3 * i + j] += m * UA[3 * a + i]; }
    for (int i = 0; i < na; i += 3) for (int k = 0; k < 3; k++) { double v = 0; for (int l = 0; l < 3; l++) v += MF[3 * k + l] * s0[at + i + l]; UA[N0 + i + k] = v; }
    if (!settle(N0, std::cbrt(V), s0, s1)) return false;
    if (s1) {
      const double a = MF[0], b = MF[1], c = MF[2], d = MF[3], e = MF[4], f = MF[5], g = MF[6], h = MF[7], i = MF[8], A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, v = 1 / (a * A + b * B + c * C), I[9] = {A * v, (c * h - b * i) * v, (b * f - c * e) * v, B * v, (a * i - c * g) * v, (c * d - a * f) * v, C * v, (b * g - a * h) * v, (a * e - b * d) * v};
      for (int q = 0; q < na; q += 3) for (int k = 0; k < 3; k++) { double t = 0; for (int l = 0; l < 3; l++) t += I[3 * k + l] * UA[N0 + q + l]; s1[at + q + k] = t; }
    }
    return true;
  }
};
}  // namespace
}  // namespace cw
