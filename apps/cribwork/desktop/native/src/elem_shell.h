/* the shell elements of js/elements.js (MITC4 with incompatible membrane modes, and the discrete-shear triangle with Felippa's membrane) on four elements
   at a time. Included by elem_impl.h. The remarks on the method are in js/elements.js */
namespace cw {
namespace {
enum { NR = 9 };
struct Shell { P4 BS[4 * NR * 24], BI[4 * 12], SA[4], RS[9], X[12], DM[9], DS[4], DBS[NR * 24], KL[28 * 28]; };
inline P4 len3(P4 a, P4 b, P4 c) { return root(a * a + b * b + c * c); }

int shellFrame(int n, const P4 *x, P4 *R) {
  P4 c[3], d[3];
  if (n == 3) for (int i = 0; i < 3; i++) { c[i] = x[3 + i] - x[i]; d[i] = x[6 + i] - x[i]; }
  else for (int i = 0; i < 3; i++) { c[i] = x[3 + i] + x[6 + i] - x[i] - x[9 + i]; d[i] = x[6 + i] + x[9 + i] - x[i] - x[3 + i]; }
  P4 a = c[1] * d[2] - c[2] * d[1], b = c[2] * d[0] - c[0] * d[2], z = c[0] * d[1] - c[1] * d[0]; const P4 h = len3(a, b, z), l = len3(c[0], c[1], c[2]); const int bad = badLane(h); if (bad >= 0) return bad;
  a = a / h; b = b / h; z = z / h; for (int i = 0; i < 3; i++) c[i] = c[i] / l;
  R[0] = c[0]; R[1] = c[1]; R[2] = c[2]; R[3] = b * c[2] - z * c[1]; R[4] = z * c[0] - a * c[2]; R[5] = a * c[1] - b * c[0]; R[6] = a; R[7] = b; R[8] = z;
  return -1;
}
/* plane-stress and transverse shear moduli in element axes */
void shellD(const Elem &E, Shell &H) {
  const double *D = E.D; P4 *M = H.DM, *S = H.DS;
  if (!E.ortho) { for (int i = 0; i < 9; i++) M[i] = all(0); M[0] = all(D[0]); M[1] = all(D[1]); M[3] = all(D[6]); M[4] = all(D[7]); M[8] = all(D[21]); S[0] = S[3] = all(E.g1); S[1] = S[2] = all(0); return; }
  P4 k, s; for (int l = 0; l < 4; l++) { double x = H.RS[0][l], y = H.RS[3][l]; if (x * x + y * y < 1e-6) { x = H.RS[1][l]; y = H.RS[4][l]; } const double h = std::sqrt(x * x + y * y); k[l] = x / h; s[l] = y / h; }
  const P4 A[9] = {k * k, s * s, k * s, s * s, k * k, -k * s, -2.0 * k * s, 2.0 * k * s, k * k - s * s}; const double Q[9] = {D[0], D[1], 0, D[6], D[7], 0, 0, 0, D[21]};
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) { P4 v = all(0); for (int a = 0; a < 3; a++) for (int b = 0; b < 3; b++) v += A[3 * a + i] * Q[3 * a + b] * A[3 * b + j]; M[3 * i + j] = v; }
  S[0] = k * k * E.g1 + s * s * E.g2; S[3] = s * s * E.g1 + k * k * E.g2; S[1] = S[2] = k * s * (E.g1 - E.g2);
}
const double HX4[4][2] = {{-1, -1}, {1, -1}, {1, 1}, {-1, 1}};
int shell4B(Shell &H) {
  P4 *BS = H.BS, *BI = H.BI; const P4 *X = H.X; const double q3 = 1 / std::sqrt(3.0), SG1[2] = {-q3, q3}; const P4 zero = all(0);
  for (int i = 0; i < 4 * NR * 24; i++) BS[i] = zero;
  static const int pairs[4][2] = {{0, 1}, {3, 2}, {0, 3}, {1, 2}}; const P4 l = (X[3] + X[6] - X[0] - X[9]) / all(4), d1 = (X[6] + X[9] - X[0] - X[3]) / all(4), d2 = (X[7] + X[10] - X[1] - X[4]) / all(4), j0 = l * d2;
  for (int g = 0; g < 4; g++) {
    const double r = SG1[g & 1], s = SG1[g >> 1]; P4 *B = BS + g * NR * 24; P4 a0 = zero, a1 = zero, a2 = zero, b0 = zero, b1 = zero, b2 = zero;
    for (int a = 0; a < 4; a++) { const double *p = HX4[a], u = (p[0] * (1 + p[1] * s)) / 4, v = (p[1] * (1 + p[0] * r)) / 4; a0 += u * X[3 * a]; a1 += u * X[3 * a + 1]; a2 += u * X[3 * a + 2]; b0 += v * X[3 * a]; b1 += v * X[3 * a + 1]; b2 += v * X[3 * a + 2]; }
    P4 nx = a1 * b2 - a2 * b1, ny = a2 * b0 - a0 * b2, nz = a0 * b1 - a1 * b0; const P4 j = len3(nx, ny, nz); const int bad = badLane(nz); if (bad >= 0) return bad;
    nx = nx / j; ny = ny / j; nz = nz / j; H.SA[g] = j;
    P4 tx = 1.0 - nx * nx, ty = -nx * ny, tz = -nx * nz; const P4 tl = len3(tx, ty, tz); tx = tx / tl; ty = ty / tl; tz = tz / tl;
    const P4 sx = ny * tz - nz * ty, sy = nz * tx - nx * tz, sz = nx * ty - ny * tx, j11 = a0 * tx + a1 * ty + a2 * tz, j12 = a0 * sx + a1 * sy + a2 * sz, j21 = b0 * tx + b1 * ty + b2 * tz, j22 = b0 * sx + b1 * sy + b2 * sz, rx = j22 / j, sX = -j12 / j, ry = -j21 / j, sY = j11 / j;
    for (int a = 0; a < 4; a++) {
      const double *p = HX4[a], u = (p[0] * (1 + p[1] * s)) / 4, v = (p[1] * (1 + p[0] * r)) / 4, N = ((1 + p[0] * r) * (1 + p[1] * s)) / 4; const P4 dx = u * rx + v * sX, dy = u * ry + v * sY; P4 *q = B + 6 * a;
      q[0] = dx * tx; q[1] = dx * ty; q[2] = dx * tz; q[24] = dy * sx; q[25] = dy * sy; q[26] = dy * sz; q[48] = dy * tx + dx * sx; q[49] = dy * ty + dx * sy; q[50] = dy * tz + dx * sz;
      q[75] = -dx * ty; q[76] = dx * tx; q[99] = -dy * sy; q[100] = dy * sx; q[123] = -dy * ty - dx * sy; q[124] = dy * tx + dx * sx;
      q[192] = (dy * tx - dx * sx) / all(2); q[193] = (dy * ty - dx * sy) / all(2); q[194] = (dy * tz - dx * sz) / all(2); q[195] = N * nx; q[196] = N * ny; q[197] = N * nz;
    }
    for (int k = 0; k < 4; k++) {
      const int a = pairs[k][0], b = pairs[k][1]; const double f = k == 0 ? (1 - s) / 2 : k == 1 ? (1 + s) / 2 : k == 2 ? (1 - r) / 2 : (1 + r) / 2; const P4 cx = f * (k < 2 ? rx : sX), cy = f * (k < 2 ? ry : sY);
      const P4 ex = X[3 * b] - X[3 * a], ey = X[3 * b + 1] - X[3 * a + 1], ez = X[3 * b + 2] - X[3 * a + 2], gx = ex / all(4), gy = ey / all(4), t = ez / (ex * ex + ey * ey + ez * ez), n0 = -t * ex, n1 = -t * ey, n2 = 1.0 - t * ez;
      for (int e = 0; e < 2; e++) { P4 *q = B + 144 + 6 * (e ? b : a); const double w = e ? 0.5 : -0.5; q[0] += cx * w * n0; q[1] += cx * w * n1; q[2] += cx * w * n2; q[24] += cy * w * n0; q[25] += cy * w * n1; q[26] += cy * w * n2; q[3] -= cx * gy; q[27] -= cy * gy; q[4] += cx * gx; q[28] += cy * gx; }
    }
    const P4 c = (-2.0 * j0) / j, g0x = (c * r) / l, g0y = (-c * r * d1) / j0, g1y = (c * s) / d2; P4 *i = BI + 12 * g; for (int k = 0; k < 12; k++) i[k] = zero;
    i[0] = g0x; i[5] = g0y; i[8] = g0y; i[9] = g0x; i[7] = g1y; i[10] = g1y;
  }
  return -1;
}
int shell3B(Shell &H, double h) {
  static const int nxt[3] = {1, 2, 0}, prv[3] = {2, 0, 1}, QI[3][9] = {{0, 1, 2, 3, 4, 5, 6, 7, 8}, {8, 6, 7, 2, 0, 1, 5, 3, 4}, {4, 5, 3, 7, 8, 6, 1, 2, 0}}; static const double B1[9] = {1, 2, 1, 0, 1, -1, -1, -1, -2}, TRI[3][3] = {{1. / 6, 1. / 6, 1. / 6}, {2. / 3, 1. / 6, 1. / 6}, {1. / 6, 2. / 3, 1. / 6}};
  P4 *BS = H.BS, *DM = H.DM, *DS = H.DS; const P4 *X = H.X; const P4 zero = all(0); for (int i = 0; i < 3 * NR * 24; i++) BS[i] = zero;
  auto x = [&](int i, int j) { return X[3 * i] - X[3 * j]; }; auto y = [&](int i, int j) { return X[3 * i + 1] - X[3 * j + 1]; };
  const P4 A2 = x(1, 0) * y(2, 0) - x(2, 0) * y(1, 0), A = A2 / all(2); const int bad = badLane(A); if (bad >= 0) return bad;
  P4 b0; for (int l = 0; l < 4; l++) { const double nu = std::min(0.499, std::max(0.0, DM[1][l] / DM[4][l])); b0[l] = 1.5 * std::sqrt(std::max(0.5 * (1 - 4 * nu * nu), 0.01)); }
  P4 dx[3], dy[3], l2[3], TT[27], TE[9], HB[27];
  for (int i = 0; i < 3; i++) { dx[i] = y(nxt[i], prv[i]) / A2; dy[i] = x(prv[i], nxt[i]) / A2; const P4 p = x(nxt[i], i), q = y(nxt[i], i); l2[i] = p * p + q * q; }
  for (int r = 0; r < 3; r++) for (int i = 0; i < 3; i++) { TT[9 * r + 3 * i] = x(prv[i], nxt[i]) / (4.0 * A); TT[9 * r + 3 * i + 1] = y(prv[i], nxt[i]) / (4.0 * A); TT[9 * r + 3 * i + 2] = all(r == i ? 1 : 0); }
  for (int k = 0; k < 3; k++) { const int a = k, b = nxt[k], c = prv[k]; const P4 f = l2[k] / (4.0 * A * A); TE[k] = y(b, c) * y(a, c) * f; TE[3 + k] = x(b, c) * x(a, c) * f; TE[6 + k] = (y(b, c) * x(c, a) + x(c, b) * y(a, c)) * f; }
  const P4 Db = ((DM[0] + DM[4]) / all(2)) * (h * h * h / 12), Dg = (5. / 6) * ((DS[0] + DS[3]) / all(2)) * h;
  for (int g = 0; g < 3; g++) {
    const double L[3] = {1 - TRI[g][0] - TRI[g][1], TRI[g][0], TRI[g][1]}; P4 *B = BS + g * NR * 24; H.SA[g] = 2.0 * A * TRI[g][2];
    for (int i = 0; i < 3; i++) {
      P4 *q = B + 6 * i; const int j = nxt[i], k = prv[i]; const double al = 1.5; q[0] = dx[i]; q[25] = dy[i]; q[48] = dy[i]; q[49] = dx[i];
      q[5] = ((al / 6) * y(j, k) * (y(i, k) - y(j, i))) / A2; q[29] = ((al / 6) * x(k, j) * (x(k, i) - x(i, j))) / A2; q[53] = ((al / 3) * (x(k, i) * y(i, k) - x(i, j) * y(j, i))) / A2;
    }
    for (int r = 0; r < 3; r++) for (int c = 0; c < 9; c++) { P4 s = zero; const P4 f = (2.0 * A) / (3.0 * l2[r]); for (int k = 0; k < 3; k++) { double q = 0; for (int n = 0; n < 3; n++) q += L[n] * B1[QI[n][3 * r + k]]; s += f * q * TT[9 * k + c]; } HB[9 * r + c] = s; }
    for (int r = 0; r < 3; r++) for (int c = 0; c < 9; c++) { const int n = c / 3, i = c % 3; B[24 * r + 6 * n + (i == 2 ? 5 : i)] += b0 * (TE[3 * r] * HB[c] + TE[3 * r + 1] * HB[9 + c] + TE[3 * r + 2] * HB[18 + c]); }
    for (int i = 0; i < 3; i++) { P4 *q = B + 72 + 6 * i; q[4] = dx[i]; q[27] = -dy[i]; q[52] = dy[i]; q[51] = -dx[i]; }
    for (int k = 0; k < 3; k++) {
      const int a = k, b = nxt[k]; const P4 cx = x(b, a), cy = y(b, a), len = root(l2[k]), C = cx / len, Sn = cy / len, ph = (12.0 * Db) / (Dg * l2[k]), f = -3.0 / (2.0 * len * (1.0 + ph)), Px = 4.0 * (L[a] * dx[b] + L[b] * dx[a]), Py = 4.0 * (L[a] * dy[b] + L[b] * dy[a]);
      auto add = [&](int row, P4 v) { P4 *q = B + 24 * row; q[6 * b + 2] += v * f; q[6 * a + 2] -= v * f; for (int n : {a, b}) { q[6 * n + 4] += (v * f * cx) / all(2); q[6 * n + 3] -= (v * f * cy) / all(2); } };
      add(3, Px * C); add(4, Py * Sn); add(5, Py * C + Px * Sn);
      const P4 w = (-2. / 3) * ph * len; add(6, w * (L[a] * dx[b] - L[b] * dx[a])); add(7, w * (L[a] * dy[b] - L[b] * dy[a]));
    }
  }
  return -1;
}
/* stiffness of four shells in global axes: lower triangle in KK, rows of 6n */
int shellK(const Elem &E, Work &W) {
  thread_local Buf buf; Shell &H = *reinterpret_cast<Shell *>(buf.need(sizeof(Shell) / 8)); const int n = E.npe, N = 6 * n, na = n == 4 ? 4 : 0, m = N + na; const double h = E.th, arm = E.arm; const P4 zero = all(0);
  int bad = shellFrame(n, W.xe, H.RS); if (bad >= 0) return bad;
  P4 C[3] = {zero, zero, zero}; for (int a = 0; a < n; a++) for (int i = 0; i < 3; i++) C[i] += W.xe[3 * a + i] / all(n);
  for (int a = 0; a < n; a++) { const P4 x = W.xe[3 * a] - C[0], y = W.xe[3 * a + 1] - C[1], z = W.xe[3 * a + 2] - C[2]; for (int i = 0; i < 3; i++) H.X[3 * a + i] = H.RS[3 * i] * x + H.RS[3 * i + 1] * y + H.RS[3 * i + 2] * z; }
  shellD(E, H); const int ng = n == 4 ? 4 : 3; bad = n == 4 ? shell4B(H) : shell3B(H, h); if (bad >= 0) return bad;
  if (arm != 0) for (int r = 0; r < ng * NR; r++) for (int a = 0; a < n; a++) { P4 *q = H.BS + r * 24 + 6 * a; q[4] += arm * q[0]; q[3] -= arm * q[1]; }
  const double b3 = h * h * h / 12, sh = (5. / 6) * h; P4 dr = zero; if (n == 4) { const P4 area = H.SA[0] + H.SA[1] + H.SA[2] + H.SA[3]; P4 f; for (int l = 0; l < 4; l++) f[l] = std::min(0.1, 0.002 + (0.5 * h * h) / area[l]); dr = f * H.DM[8] * h; }
  P4 *K = H.KL, *D = H.DBS; const P4 *DM = H.DM, *DS = H.DS; for (int i = 0; i < m; i++) for (int j = 0; j <= i; j++) K[i * m + j] = zero;
  for (int g = 0; g < ng; g++) {
    const P4 w = H.SA[g], *B = H.BS + g * NR * 24;
    for (int j = 0; j < N; j++) {
      const P4 a = B[j], b = B[24 + j], c = B[48 + j], d = B[72 + j], e = B[96 + j], f = B[120 + j], p = B[144 + j], q = B[168 + j];
      for (int i = 0; i < 3; i++) { D[24 * i + j] = w * h * (DM[3 * i] * a + DM[3 * i + 1] * b + DM[3 * i + 2] * c); D[72 + 24 * i + j] = w * b3 * (DM[3 * i] * d + DM[3 * i + 1] * e + DM[3 * i + 2] * f); }
      D[144 + j] = w * sh * (DS[0] * p + DS[1] * q); D[168 + j] = w * sh * (DS[2] * p + DS[3] * q); D[192 + j] = w * dr * B[192 + j];
    }
    for (int r = 0; r < (na ? NR : NR - 1); r++) for (int i = 0; i < N; i++) { const P4 v = B[24 * r + i]; if (v[0] == 0 && v[1] == 0 && v[2] == 0 && v[3] == 0) continue; P4 *t = K + i * m; const P4 *q = D + 24 * r; for (int j = 0; j <= i; j++) t[j] += v * q[j]; }
    for (int i = 0; i < na; i++) {
      P4 *t = K + (N + i) * m, I[3]; const P4 *u = H.BI + 12 * g; for (int r = 0; r < 3; r++) I[r] = w * h * (DM[3 * r] * u[i] + DM[3 * r + 1] * u[4 + i] + DM[3 * r + 2] * u[8 + i]);
      for (int j = 0; j < N; j++) t[j] += I[0] * B[j] + I[1] * B[24 + j] + I[2] * B[48 + j];
      for (int j = 0; j <= i; j++) t[N + j] += I[0] * u[j] + I[1] * u[4 + j] + I[2] * u[8 + j];
    }
  }
  if (na) condense(K, m, na);
  const P4 *R = H.RS; auto at = [&](int i, int j) { return i >= j ? K[i * m + j] : K[j * m + i]; };
  for (int a = 0; a < N; a += 3) for (int b = 0; b <= a; b += 3) {
    P4 T[9]; for (int i = 0; i < 3; i++) { const P4 x = at(a + i, b), y = at(a + i, b + 1), z = at(a + i, b + 2); for (int j = 0; j < 3; j++) T[3 * i + j] = x * R[j] + y * R[3 + j] + z * R[6 + j]; }
    for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) W.KK[(a + i) * N + b + j] = R[i] * T[j] + R[3 + i] * T[3 + j] + R[6 + i] * T[6 + j];
  }
  return -1;
}
/* mass of four shells whose nodes lie on the middle surface: lower triangle in KK, rows of 6n */
int shellM(const Elem &E, bool lumped, Work &S) {
  const Table &tb = E.m; const int n = E.npe, N = 6 * n; P4 M[16], V = all(0); const double f = E.rho * E.th, rot = (E.th * E.th) / 12; for (int i = 0; i < n * n; i++) M[i] = all(0);
  for (int g = 0; g < tb.n; g++) {
    const double *dN = tb.dN + 3 * g * n, *Ns = tb.N + g * n; P4 a = all(0), b = a, c = a, d = a, e = a, ff = a;
    for (int k = 0; k < n; k++) { const P4 x = S.xe[3 * k], y = S.xe[3 * k + 1], z = S.xe[3 * k + 2]; const double r = dN[3 * k], s = dN[3 * k + 1]; a += r * x; b += r * y; c += r * z; d += s * x; e += s * y; ff += s * z; }
    const P4 w = len3(b * ff - c * e, c * d - a * ff, a * e - b * d) * tb.w[g]; V += w; for (int p = 0; p < n; p++) { const P4 z = w * f * Ns[p]; for (int q = 0; q <= p; q++) M[p * n + q] += z * Ns[q]; }
  }
  V *= all(f);
  if (lumped) { P4 t = all(0); for (int a = 0; a < n; a++) t += M[a * n + a]; for (int a = 0; a < n; a++) for (int b = 0; b <= a; b++) M[a * n + b] = a == b ? (M[a * n + a] * V) / t : all(0); }
  for (int i = 0; i < N; i++) for (int j = 0; j <= i; j++) S.KK[i * N + j] = i % 6 == j % 6 ? M[(i / 6) * n + j / 6] * (i % 6 < 3 ? 1.0 : rot) : all(0);
  return -1;
}
}  // namespace
}  // namespace cw
