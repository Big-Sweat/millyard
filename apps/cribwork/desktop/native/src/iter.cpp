#include "iter.h"
#include "ldl.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <memory>
namespace cw {
double vdot(i64 n, const double *a, const double *b) {
  const i64 g = 1 << 14, m = (n + g - 1) / g; if (m < 2) return kern().dot(n, a, b);
  std::vector<double> s(m); chunks(n, g, [&](i64 i, i64 e) { s[i / g] = kern().dot(e - i, a + i, b + i); });
  double t = 0; for (double v : s) t += v; return t;
}
void mdot(i64 n, i64 k, const double *const *v, const double *w, double *c) {
  const i64 g = 2048, m = (n + g - 1) / g; std::vector<double> s((size_t)(m * k));
  chunks(n, 8 * g, [&](i64 a, i64 b) { for (i64 i = a; i < b; i += g) for (i64 q = 0; q < k; q++) s[i / g * k + q] = kern().dot(std::min(g, n - i), v[q] + i, w + i); });
  for (i64 q = 0; q < k; q++) { double t = 0; for (i64 i = 0; i < m; i++) t += s[i * k + q]; c[q] = t; }
}
void maxpy(i64 n, i64 k, const double *const *v, const double *c, double sign, double *w) {
  chunks(n, 1 << 14, [&](i64 a, i64 b) { for (i64 i = a; i < b; i += 1024) for (i64 q = 0; q < k; q++) if (c[q] != 0) kern().axpy(std::min<i64>(1024, b - i), sign * c[q], v[q] + i, w + i); });
}
void lincomb(i64 n, i64 k, i64 m, const double *const *v, const double *C, double *const *x) {
  chunks(n, 1 << 13, [&](i64 a, i64 b) { for (i64 i = a; i < b; i += 512) { const i64 e = std::min<i64>(512, b - i); for (i64 j = 0; j < m; j++) { std::memset(x[j] + i, 0, (size_t)e * 8); for (i64 q = 0; q < k; q++) if (C[q * m + j] != 0) kern().axpy(e, C[q * m + j], v[q] + i, x[j] + i); } } });
}

/* ---------- y = A x ---------- */
void Pattern::init() {
  run.assign(n, 1);
  for (i64 j = 0; j + 1 < n; j++) { /* column j+1 = column j without its first row */
    const int a = ptr[j] + 1, b = ptr[j + 1], len = b - a;
    run[j] = len == ptr[j + 2] - b && len > 0 && !std::memcmp(&idx[a], &idx[b], (size_t)len * 4) ? 2 : 1;
  }
  for (i64 j = n - 2; j >= 0; j--) if (run[j] == 2) run[j] = 1 + run[j + 1];
}
/* columns j0..j1-1. Rows from `edge` on belong to other threads and go to o[row - edge] */
static void mulCols(const Pattern &P, const double *a, const double *x, double *y, i64 j0, i64 j1, i64 edge, double *o) {
  const int *ptr = P.ptr.data(), *idx = P.idx.data();
  for (i64 j = j0; j < j1;) {
    const i64 g = std::min<i64>(3, std::min<i64>(P.run[j], j1 - j));
    if (g == 3) { /* three dofs of a node together */
      const i64 p0 = ptr[j], p1 = ptr[j + 1], p2 = ptr[j + 2], len = ptr[j + 3] - p2 - 1; const double *A = a + p0, *B = a + p1, *C = a + p2; const int *r = idx + p2 + 1;
      const double u = x[j], v = x[j + 1], w = x[j + 2];
      double s = A[0] * u + A[1] * v + A[2] * w, t = A[1] * u + B[0] * v + B[1] * w, q = A[2] * u + B[1] * v + C[0] * w; A += 3; B += 2; C += 1; i64 k = 0;
      for (; k < len; k++) { const i64 i = r[k]; if (i >= edge) break; const double e = A[k], f = B[k], h = C[k], xi = x[i]; y[i] += e * u + f * v + h * w; s += e * xi; t += f * xi; q += h * xi; }
      for (; k < len; k++) { const i64 i = r[k]; const double e = A[k], f = B[k], h = C[k], xi = x[i]; o[i - edge] += e * u + f * v + h * w; s += e * xi; t += f * xi; q += h * xi; }
      y[j] += s; y[j + 1] += t; y[j + 2] += q; j += 3; continue;
    }
    i64 p = ptr[j]; const i64 e = ptr[j + 1]; const double u = x[j]; double s = a[p] * u;
    for (p++; p < e && idx[p] < edge; p++) { const int i = idx[p]; s += a[p] * x[i]; y[i] += a[p] * u; }
    for (; p < e; p++) { const int i = idx[p]; s += a[p] * x[i]; o[i - edge] += a[p] * u; }
    y[j] += s; j++;
  }
}
void Pattern::mul(const double *a, const double *x, double *y) {
  const i64 nnz = ptr[n]; const int want = nnz < 60000 ? 1 : threads();
  if (want == 1) { std::memset(y, 0, (size_t)n * 8); mulCols(*this, a, x, y, 0, n, n, nullptr); return; }
  if (T != want) { /* equal shares of the entries, whole nodes, and how far each share reaches */
    T = want; cut.assign(T + 1, n); cut[0] = 0; top.assign(T + 1, 0); i64 total = 0;
    for (int t = 1; t < T; t++) { i64 j = std::lower_bound(ptr.begin(), ptr.end(), (int)(nnz / T * t)) - ptr.begin(); while (j > 0 && j < n && run[j - 1] > 1) j--; cut[t] = std::max(cut[t - 1], std::min(j, n)); }
    for (int t = 0; t < T; t++) { i64 hi = cut[t + 1]; for (i64 j = cut[t]; j < cut[t + 1]; j++) hi = std::max<i64>(hi, idx[ptr[j + 1] - 1] + 1); top[t] = hi - cut[t + 1]; total += top[t]; }
    over.assign(total + 8, 0);
  }
  std::vector<double *> o(T); { double *p = over.data(); for (int t = 0; t < T; t++) { o[t] = p; p += top[t]; } }
  par(T, [&](i64 t) { std::memset(y + cut[t], 0, (size_t)(cut[t + 1] - cut[t]) * 8); std::memset(o[t], 0, (size_t)top[t] * 8); mulCols(*this, a, x, y, cut[t], cut[t + 1], cut[t + 1], o[t]); });
  par(T, [&](i64 t) { for (i64 u = 0; u < t; u++) { const i64 a0 = std::max(cut[t], cut[u + 1]), a1 = std::min(cut[t + 1], cut[u + 1] + top[u]); const double *p = o[u] - cut[u + 1]; for (i64 i = a0; i < a1; i++) y[i] += p[i]; } });
}

/* ---------- conjugate gradients ---------- */
void Cg::structure(const Pattern &P) {
  n = P.n; const int *Pp = P.ptr.data(), *Pi = P.idx.data();
  /* blocks: runs of up to three equations that belong together. A thermal model has one per node and stays scalar */
  std::vector<int> gs, gof(n); i64 twos = 0;
  auto same = [&](i64 j) { return P.run[j] > 1; };
  std::unique_ptr<std::atomic<unsigned char>[]> brk(new std::atomic<unsigned char>[n + 1]); auto cutAt = [&](i64 i) { brk[i].store(1, std::memory_order_relaxed); };
  chunks(n + 1, 8192, [&](i64 u, i64 e) { for (i64 j = u; j < e; j++) brk[j].store(0, std::memory_order_relaxed); }); cutAt(0); cutAt(n);
  chunks(n, 2048, [&](i64 u, i64 e) { for (i64 j = u; j < e; j++) { if (j + 1 < n && !same(j)) cutAt(j + 1); if (j > 0 && same(j - 1)) continue; /* a column equal to the last one cuts nothing new */ i64 prev = j - 1; for (int p = Pp[j]; p < Pp[j + 1]; p++) { const int i = Pi[p]; if (i != prev + 1) { if (p > Pp[j]) cutAt(prev + 1); cutAt(i); } prev = i; } cutAt(prev + 1); } });
  for (i64 j = 0, k = 0; j < n; j++) { if (brk[j].load(std::memory_order_relaxed) || j - k == 3) { k = j; gs.push_back((int)j); } gof[j] = (int)gs.size() - 1; if (j > k) twos++; }
  b = twos * 3 > n ? 3 : 1;
  if (b == 1) { gs.resize(n); for (i64 j = 0; j < n; j++) gs[j] = gof[j] = (int)j; }
  nb = (i64)gs.size(); gs.push_back((int)n);
  /* block graph */
  std::vector<i64> deg(nb + 1, 0); std::vector<i64> lp(nb + 1, 0); std::vector<int> li;
  auto below = [&](i64 g, int *out) { int last = -1, c = 0; const i64 j = gs[g]; for (int p = Pp[j]; p < Pp[j + 1]; p++) { const int h = gof[Pi[p]]; if (h != last && h != g) { if (out) out[c] = h; c++; } last = h; } return c; };
  chunks(nb, 1024, [&](i64 u, i64 e) { for (i64 g = u; g < e; g++) lp[g + 1] = below(g, nullptr); }); for (i64 g = 0; g < nb; g++) lp[g + 1] += lp[g];
  li.resize((size_t)lp[nb]); chunks(nb, 1024, [&](i64 u, i64 e) { for (i64 g = u; g < e; g++) below(g, li.data() + lp[g]); });
  for (i64 g = 0; g < nb; g++) { deg[g + 1] += lp[g + 1] - lp[g]; for (i64 p = lp[g]; p < lp[g + 1]; p++) deg[li[p] + 1]++; }
  for (i64 g = 0; g < nb; g++) deg[g + 1] += deg[g];
  std::vector<int> adj((size_t)deg[nb]); { std::vector<i64> at(deg.begin(), deg.end() - 1); for (i64 g = 0; g < nb; g++) for (i64 p = lp[g]; p < lp[g + 1]; p++) { adj[at[g]++] = li[p]; adj[at[li[p]]++] = (int)g; } }
  /* breadth-first order from a far end: neighbours stay close, regions become slices */
  std::vector<int> ord(nb), inv(nb, -1); i64 k = 0;
  auto sweep = [&](int s, i64 from, bool mark) { i64 h = from, t = from; ord[t++] = s; inv[s] = (int)from; while (h < t) { const int v = ord[h++]; for (i64 p = deg[v]; p < deg[v + 1]; p++) if (inv[adj[p]] < 0) { inv[adj[p]] = (int)t; ord[t++] = adj[p]; } } const int far = ord[t - 1]; if (!mark) for (i64 i = from; i < t; i++) inv[ord[i]] = -1; k = t; return far; };
  for (i64 g = 0; g < nb; g++) if (inv[g] < 0) { const i64 at = k; int s = sweep((int)g, at, false); s = sweep(s, at, false); sweep(s, at, true); }
  pos.resize(n); for (i64 j = 0; j < n; j++) pos[j] = inv[gof[j]] * b + (int)(j - gs[gof[j]]);
  /* lower block columns in the new order, diagonal first */
  ptr.assign(nb + 1, 0); for (i64 g = 0; g < nb; g++) { ptr[inv[g] + 1]++; for (i64 p = lp[g]; p < lp[g + 1]; p++) ptr[std::min(inv[g], inv[li[p]]) + 1]++; }
  for (i64 g = 0; g < nb; g++) ptr[g + 1] += ptr[g];
  idx.resize(ptr[nb]); { std::vector<i64> at(ptr.begin(), ptr.end() - 1); for (i64 g = 0; g < nb; g++) idx[at[g]++] = (int)g; for (i64 g = 0; g < nb; g++) for (i64 p = lp[g]; p < lp[g + 1]; p++) { const int u = std::min(inv[g], inv[li[p]]), v = std::max(inv[g], inv[li[p]]); idx[at[u]++] = v; } }
  chunks(nb, 1024, [&](i64 u, i64 e) { for (i64 g = u; g < e; g++) std::sort(idx.begin() + ptr[g] + 1, idx.begin() + ptr[g + 1]); });
  if (ptr[nb] * b * b > 2147483000) { ok = false; return; }
  ok = true; vmap.resize(P.ptr[n]);
  chunks(n, 2048, [&](i64 u, i64 e) { for (i64 j = u; j < e; j++) { int lb = -1; i64 at = 0; const int bj = pos[j] / b, cj = pos[j] % b; for (int p = Pp[j]; p < Pp[j + 1]; p++) { const int bi = pos[Pi[p]] / b, ci = pos[Pi[p]] % b; if (bi != lb) { const int c = std::min(bi, bj), r = std::max(bi, bj); at = std::lower_bound(idx.begin() + ptr[c], idx.begin() + ptr[c + 1], r) - idx.begin(); lb = bi; } vmap[p] = (int)(at * b * b + (bi >= bj ? cj * b + ci : ci * b + cj)); } } });
  const i64 N = nb * b; for (auto *v : {&x, &r, &z, &p, &q, &bb}) v->assign(N, 0); sc.assign(N, 1);
  dom.clear();
}
/* places not used by an equation keep a 1 on the diagonal */
void Cg::values(const Pattern &P, const double *a) {
  const i64 B = b * b; val.resize(ptr[nb] * B); chunks((i64)val.size(), 1 << 16, [&](i64 u, i64 e) { std::memset(&val[u], 0, (size_t)(e - u) * 8); });
  for (i64 g = 0; g < nb; g++) for (int c = 0; c < b; c++) val[ptr[g] * B + c * (b + 1)] = 1;
  chunks(n, 4096, [&](i64 u, i64 e) { for (i64 j = u; j < e; j++) { const i64 g = pos[j] / b; double *D = &val[ptr[g] * B]; const int cj = pos[j] % b; for (int p = P.ptr[j]; p < P.ptr[j + 1]; p++) { val[vmap[p]] = a[p]; if (b == 3 && p > P.ptr[j] && pos[P.idx[p]] / b == g) D[(pos[P.idx[p]] % b) * 3 + cj] = a[p]; } } });
  const int T = threads();
  if ((int)dom.size() != T + 1) {
    dom.assign(T + 1, nb); dom[0] = 0; for (int t = 1; t < T; t++) dom[t] = std::max<i64>(dom[t - 1], std::lower_bound(ptr.begin(), ptr.end(), ptr[nb] / T * t) - ptr.begin());
    reach.assign(T, 0); pe.resize(nb); i64 tot = 0;
    for (int t = 0; t < T; t++) { i64 hi = dom[t + 1]; for (i64 g = dom[t]; g < dom[t + 1]; g++) { hi = std::max<i64>(hi, idx[ptr[g + 1] - 1] + 1); pe[g] = std::lower_bound(idx.begin() + ptr[g], idx.begin() + ptr[g + 1], (int)std::min<i64>(dom[t + 1], 2147483647)) - idx.begin(); } reach[t] = hi - dom[t + 1]; tot += reach[t]; }
    over.assign(tot * b + 8, 0);
  }
}
/* y = A x and x . y */
void Cg::apply(const double *X, double *Y, double *xy) {
  const int T = (int)dom.size() - 1; std::vector<double *> o(T); std::vector<double> s(T, 0); { double *p0 = over.data(); for (int t = 0; t < T; t++) { o[t] = p0; p0 += reach[t] * b; } }
  par(T, [&](i64 t) {
    const i64 g0 = dom[t], g1 = dom[t + 1]; std::memset(Y + g0 * b, 0, (size_t)((g1 - g0) * b) * 8); std::memset(o[t], 0, (size_t)(reach[t] * b) * 8);
    if (b == 1) for (i64 j = g0; j < g1; j++) { i64 p0 = ptr[j]; const double u = X[j]; double v = val[p0] * u; for (p0++; p0 < ptr[j + 1]; p0++) { const i64 i = idx[p0]; v += val[p0] * X[i]; (i < g1 ? Y[i] : o[t][i - g1]) += val[p0] * u; } Y[j] += v; }
    else for (i64 j = g0; j < g1; j++) {
      i64 p0 = ptr[j]; const double *B = &val[9 * p0], u = X[3 * j], v = X[3 * j + 1], w = X[3 * j + 2]; double s0 = B[0] * u + B[3] * v + B[6] * w, s1 = B[1] * u + B[4] * v + B[7] * w, s2 = B[2] * u + B[5] * v + B[8] * w;
      for (p0++, B += 9; p0 < ptr[j + 1]; p0++, B += 9) {
        const i64 i = idx[p0]; const double *c = X + 3 * i; double *y = i < g1 ? Y + 3 * i : o[t] + 3 * (i - g1); const double c0 = c[0], c1 = c[1], c2 = c[2];
        y[0] += B[0] * u + B[3] * v + B[6] * w; y[1] += B[1] * u + B[4] * v + B[7] * w; y[2] += B[2] * u + B[5] * v + B[8] * w;
        s0 += B[0] * c0 + B[1] * c1 + B[2] * c2; s1 += B[3] * c0 + B[4] * c1 + B[5] * c2; s2 += B[6] * c0 + B[7] * c1 + B[8] * c2;
      }
      Y[3 * j] += s0; Y[3 * j + 1] += s1; Y[3 * j + 2] += s2;
    }
  });
  par(T, [&](i64 t) {
    for (i64 u = 0; u < t; u++) { const i64 a0 = std::max(dom[t], dom[u + 1]) * b, a1 = std::min(dom[t + 1], dom[u + 1] + reach[u]) * b; const double *w = o[u] - dom[u + 1] * b; for (i64 i = a0; i < a1; i++) Y[i] += w[i]; }
    s[t] = kern().dot((dom[t + 1] - dom[t]) * b, X + dom[t] * b, Y + dom[t] * b);
  });
  if (xy) { *xy = 0; for (double v : s) *xy += v; }
}
/* incomplete Cholesky of each region in single precision on the matrix scaled to a unit diagonal. A pivot that breaks down raises the diagonal and starts over */
bool Cg::precond(int k) {
  kind = k; const i64 N = nb * b, B = b * b; const int T = (int)dom.size() - 1;
  chunks(nb, 8192, [&](i64 u, i64 e) { for (i64 g = u; g < e; g++) for (int c = 0; c < b; c++) { const double d = val[ptr[g] * B + c * (b + 1)]; sc[g * b + c] = d > 0 ? (float)(1 / std::sqrt(d)) : 1.f; } });
  if (kind == 1) return true;
  L.resize(val.size()); Di.resize(b == 3 ? 6 * nb : nb); t.resize(N);
  double shift = 0;
  for (int tries = 0; tries < 15; tries++, shift = shift > 0 ? shift * 2.5 : 2e-3) {
    std::atomic<bool> bad{false};
    par(T, [&](i64 d) {
      const i64 g0 = dom[d], g1 = dom[d + 1];
      for (i64 g = g0; g < g1; g++) for (i64 p0 = ptr[g]; p0 < pe[g]; p0++) { const i64 h = idx[p0]; for (int c = 0; c < b; c++) for (int e = 0; e < b; e++) L[p0 * B + c * b + e] = (float)(val[p0 * B + c * b + e] * sc[g * b + c] * sc[h * b + e]); }
      for (i64 g = g0; g < g1 && !bad.load(std::memory_order_relaxed); g++) {
        const i64 p0 = ptr[g], e = pe[g]; float *D = &L[p0 * B];
        if (b == 1) {
          const double v = D[0] + shift; if (!(v > 2e-3)) { bad = true; return; }
          const float iv = (float)(1 / std::sqrt(v)); Di[g] = iv; for (i64 k0 = p0 + 1; k0 < e; k0++) L[k0] *= iv;
        } else {
          const double lo = 2e-3, d0 = D[0] + shift; if (!(d0 > lo)) { bad = true; return; }
          const double i0 = 1 / std::sqrt(d0), l10 = D[1] * i0, l20 = D[2] * i0, d1 = D[4] + shift - l10 * l10; if (!(d1 > lo)) { bad = true; return; }
          const double i1 = 1 / std::sqrt(d1), l21 = (D[5] - l20 * l10) * i1, d2 = D[8] + shift - l20 * l20 - l21 * l21; if (!(d2 > lo)) { bad = true; return; }
          const double i2 = 1 / std::sqrt(d2); float *V = &Di[6 * g];
          const float a = V[0] = (float)i0, m10 = V[1] = (float)(-l10 * i0 * i1), m20 = V[2] = (float)((l10 * l21 * i1 - l20) * i0 * i2), c = V[3] = (float)i1, m21 = V[4] = (float)(-l21 * i1 * i2), f = V[5] = (float)i2;
          for (i64 k0 = p0 + 1; k0 < e; k0++) { float *C = &L[9 * k0]; for (int q0 = 0; q0 < 3; q0++) { const float u = C[q0], v = C[q0 + 3], w = C[q0 + 6]; C[q0] = u * a; C[q0 + 3] = u * m10 + v * c; C[q0 + 6] = u * m20 + v * m21 + w * f; } }
        }
        for (i64 pj = p0 + 1; pj < e; pj++) {
          const i64 j = idx[pj], qe = pe[j]; i64 s = ptr[j]; const float *J = &L[pj * B];
          for (i64 pi = pj; pi < e; pi++) {
            const int i = idx[pi]; while (s < qe && idx[s] < i) s++;
            if (s == qe) break;
            if (idx[s] != i) continue;
            const float *Kq = &L[pi * B]; float *C = &L[s * B];
            if (b == 1) C[0] -= Kq[0] * J[0];
            else for (int c = 0; c < 3; c++) { const float u = J[c], v = J[c + 3], w = J[c + 6]; for (int q0 = 0; q0 < 3; q0++) C[3 * c + q0] -= Kq[q0] * u + Kq[q0 + 3] * v + Kq[q0 + 6] * w; }
          }
        }
      }
    });
    if (!bad) return true;
  }
  kind = 1; return false;
}
void Cg::smooth(const double *R, double *Z) {
  const int T = (int)dom.size() - 1;
  if (kind == 1) { chunks(nb * b, 1 << 14, [&](i64 u, i64 e) { for (i64 i = u; i < e; i++) Z[i] = R[i] * sc[i] * sc[i]; }); return; }
  par(T, [&](i64 d) {
    const i64 g0 = dom[d], g1 = dom[d + 1]; float *y = t.data();
    for (i64 i = g0 * b; i < g1 * b; i++) y[i] = (float)(R[i] * sc[i]);
    if (b == 1) {
      for (i64 g = g0; g < g1; g++) { const float v = (y[g] *= Di[g]); for (i64 k = ptr[g] + 1; k < pe[g]; k++) y[idx[k]] -= L[k] * v; }
      for (i64 g = g1; g-- > g0;) { float v = y[g]; for (i64 k = ptr[g] + 1; k < pe[g]; k++) v -= L[k] * y[idx[k]]; y[g] = v * Di[g]; }
    } else {
      for (i64 g = g0; g < g1; g++) {
        const float *V = &Di[6 * g]; float *v = y + 3 * g; const float a = V[0] * v[0], c = V[1] * v[0] + V[3] * v[1], e = V[2] * v[0] + V[4] * v[1] + V[5] * v[2]; v[0] = a; v[1] = c; v[2] = e; const float *C = &L[9 * (ptr[g] + 1)];
        for (i64 k = ptr[g] + 1; k < pe[g]; k++, C += 9) { float *u = y + 3 * (i64)idx[k]; u[0] -= C[0] * a + C[3] * c + C[6] * e; u[1] -= C[1] * a + C[4] * c + C[7] * e; u[2] -= C[2] * a + C[5] * c + C[8] * e; }
      }
      for (i64 g = g1; g-- > g0;) {
        const float *C = &L[9 * (ptr[g] + 1)], *V = &Di[6 * g]; float *v = y + 3 * g, a = v[0], c = v[1], e = v[2];
        for (i64 k = ptr[g] + 1; k < pe[g]; k++, C += 9) { const float *u = y + 3 * (i64)idx[k]; a -= C[0] * u[0] + C[1] * u[1] + C[2] * u[2]; c -= C[3] * u[0] + C[4] * u[1] + C[5] * u[2]; e -= C[6] * u[0] + C[7] * u[1] + C[8] * u[2]; }
        v[0] = V[0] * a + V[1] * c + V[2] * e; v[1] = V[3] * c + V[4] * e; v[2] = V[5] * e;
      }
    }
    for (i64 i = g0 * b; i < g1 * b; i++) Z[i] = (double)y[i] * sc[i];
  });
}
/* groups of about equal size grown along the graph, and how every unknown moves with each of its group's motions */
void Cg::groups(const int *node, const unsigned char *dir, const double *xyz) {
  geo = node && dir && xyz && b == 3; modes = b == 1 ? 1 : geo ? 6 : 3;
  const double most = std::min(3000.0, std::sqrt(0.5 * (double)ptr[nb] * b * b)); const i64 want = std::max<i64>(1, (i64)(most / modes)), size = std::max<i64>(8, nb / want + 1);
  /* neighbours both ways */
  std::vector<i64> at(nb + 2, 0); for (i64 g = 0; g < nb; g++) for (i64 k = ptr[g] + 1; k < ptr[g + 1]; k++) { at[g + 2]++; at[idx[k] + 2]++; }
  for (i64 g = 0; g < nb; g++) at[g + 2] += at[g + 1];
  std::vector<int> adj((size_t)at[nb + 1]); for (i64 g = 0; g < nb; g++) for (i64 k = ptr[g] + 1; k < ptr[g + 1]; k++) { adj[at[g + 1]++] = idx[k]; adj[at[idx[k] + 1]++] = (int)g; }
  agg.assign(nb, -1); na = 0; std::vector<int> q, edge; size_t eh = 0; i64 scan = 0; std::vector<i64> cnt;
  for (;;) { /* the next group starts beside the last ones, so few leftovers remain */
    i64 s = -1; while (eh < edge.size()) { const int v = edge[eh++]; if (agg[v] < 0) { s = v; break; } }
    if (s < 0) { while (scan < nb && agg[scan] >= 0) scan++; if (scan == nb) break; s = scan; }
    q.assign(1, (int)s); agg[s] = (int)na; size_t h = 0;
    while (h < q.size() && (i64)q.size() < size) { const int v = q[h++]; for (i64 k = at[v]; k < at[v + 1] && (i64)q.size() < size; k++) { const int u = adj[k]; if (agg[u] < 0) { agg[u] = (int)na; q.push_back(u); } } }
    if ((i64)q.size() < size / 3) { int to = -1; for (int v : q) for (i64 k = at[v]; k < at[v + 1]; k++) if (agg[adj[k]] != na) { const int a = agg[adj[k]]; if (a >= 0 && (to < 0 || cnt[a] < cnt[to])) to = a; } if (to >= 0) { for (int v : q) agg[v] = to; cnt[to] += (i64)q.size(); continue; } }
    for (int v : q) for (i64 k = at[v]; k < at[v + 1]; k++) if (agg[adj[k]] < 0) edge.push_back(adj[k]);
    cnt.push_back((i64)q.size()); na++;
  }
  memAt.assign(na + 1, 0); for (int a : agg) memAt[a + 1]++; for (i64 a = 0; a < na; a++) memAt[a + 1] += memAt[a];
  mem.resize(nb); { std::vector<int> w(memAt.begin(), memAt.end() - 1); for (i64 g = 0; g < nb; g++) mem[w[agg[g]]++] = (int)g; }
  way.assign(nb * b * modes, 0);
  if (b == 1) std::fill(way.begin(), way.end(), 1.0);
  else if (!geo) { std::vector<int> full(nb, 0); for (i64 j = 0; j < n; j++) full[pos[j] / 3]++; for (i64 g = 0; g < nb; g++) if (full[g] == 3) for (int c = 0; c < 3; c++) way[(3 * g + c) * 3 + c] = 1; }
  else {
    std::vector<double> c(4 * na, 0), rad(na, 0); for (i64 j = 0; j < n; j++) { const int a = agg[pos[j] / 3]; for (int d = 0; d < 3; d++) c[4 * a + d] += xyz[3 * (i64)node[j] + d]; c[4 * a + 3]++; }
    for (i64 a = 0; a < na; a++) if (c[4 * a + 3] > 0) for (int d = 0; d < 3; d++) c[4 * a + d] /= c[4 * a + 3];
    for (i64 j = 0; j < n; j++) { const int a = agg[pos[j] / 3]; for (int d = 0; d < 3; d++) rad[a] = std::max(rad[a], std::fabs(xyz[3 * (i64)node[j] + d] - c[4 * a + d])); }
    for (i64 j = 0; j < n; j++) {
      const int a = agg[pos[j] / 3], d = dir[j]; double *w = &way[(i64)pos[j] * 6]; const double f = rad[a] > 0 ? 1 / rad[a] : 1, *X = xyz + 3 * (i64)node[j], r[3] = {(X[0] - c[4 * a]) * f, (X[1] - c[4 * a + 1]) * f, (X[2] - c[4 * a + 2]) * f};
      if (d > 2) { w[d] = f; continue; }
      w[d] = 1; if (d == 0) { w[4] = r[2]; w[5] = -r[1]; } else if (d == 1) { w[3] = -r[2]; w[5] = r[0]; } else { w[3] = r[1]; w[4] = -r[0]; }
    }
  }
}
/* the small matrix W' A W, dense, factored once */
void Cg::coarsen() {
  const i64 m = modes, N = na * m; const int B = b;
  if (!coarse || coarse->S->n != N) { auto Y = std::make_shared<Symbolic>(); Y->n = N; Y->ns = 1; Y->ng = 0; Y->size = N * N; Y->maxW = (int)N; Y->fc = {0, (int)N}; Y->rp = {0, 0}; Y->px = {0, N * N}; Y->spar = {-1}; Y->perm.resize(N); for (i64 i = 0; i < N; i++) Y->perm[i] = (int)i; Y->finish(); coarse = std::make_shared<Ldl>(Y, 1); }
  double *C = coarse->L; chunks(N * N, 1 << 17, [&](i64 a, i64 e) { std::memset(C + a, 0, (size_t)(e - a) * 8); });
  /* row block a collects what its own columns hold; the other half follows by symmetry */
  par(na, [&](i64 a) {
    for (int q = memAt[a]; q < memAt[a + 1]; q++) {
      const i64 g = mem[q]; const double *Wg = &way[g * B * m];
      for (i64 k = ptr[g]; k < ptr[g + 1]; k++) {
        const i64 h = idx[k]; const double *A = &val[k * B * B], *Wh = &way[h * B * m], f = h == g ? 0.5 : 1; double t[3 * 6]; /* t = A Wg, rows of h */
        for (int r = 0; r < B; r++) for (i64 c = 0; c < m; c++) { double s = 0; for (int u = 0; u < B; u++) s += A[u * B + r] * Wg[u * m + c]; t[r * m + c] = s * f; }
        double *O = C + a * m * N + agg[h] * m;
        for (i64 c = 0; c < m; c++) for (i64 d = 0; d < m; d++) { double s = 0; for (int r = 0; r < B; r++) s += t[r * m + c] * Wh[r * m + d]; O[c * N + d] += s; }
      }
    }
  });
  sac.assign(N, 0); for (i64 i = 0; i < N; i++) { const double d = 2 * C[i * N + i]; sac[i] = d > 0 ? 1 / std::sqrt(d) : 0; }
  chunks((N + 63) / 64, 1, [&](i64 u, i64) { for (i64 i = u * 64; i < std::min(N, u * 64 + 64); i++) for (i64 v = 0; v <= i; v += 64) for (i64 j = v; j < std::min(i + 1, v + 64); j++) C[i * N + j] = i == j ? (sac[i] > 0 ? 1 : 0) : (C[i * N + j] + C[j * N + i]) * sac[i] * sac[j]; });
  coarse->factor(1e-9, 1e30); /* a motion that costs nothing is left out */
  cr.resize(N);
}
/* z += W (W' A W)^-1 W' r */
void Cg::lift(const double *R, double *Z) {
  const i64 m = modes, w = b * m;
  chunks(na, 4, [&](i64 a0, i64 a1) { for (i64 a = a0; a < a1; a++) { double s[6] = {0, 0, 0, 0, 0, 0}; for (int q = memAt[a]; q < memAt[a + 1]; q++) { const i64 g = mem[q]; const double *W = &way[g * w]; for (int c = 0; c < b; c++) { const double v = R[g * b + c]; for (i64 k = 0; k < m; k++) s[k] += W[c * m + k] * v; } } for (i64 k = 0; k < m; k++) cr[a * m + k] = s[k] * sac[a * m + k]; } });
  coarse->solve(cr.data(), 1);
  chunks(na, 4, [&](i64 a0, i64 a1) { for (i64 a = a0; a < a1; a++) { double s[6]; for (i64 k = 0; k < m; k++) s[k] = cr[a * m + k] * sac[a * m + k]; for (int q = memAt[a]; q < memAt[a + 1]; q++) { const i64 g = mem[q]; const double *W = &way[g * w]; for (int c = 0; c < b; c++) { double v = 0; for (i64 k = 0; k < m; k++) v += W[c * m + k] * s[k]; Z[g * b + c] += v; } } } });
}
void Cg::start(const double *B, const double *x0) {
  const i64 N = nb * b; std::fill(bb.begin(), bb.end(), 0.0); std::fill(x.begin(), x.end(), 0.0);
  for (i64 j = 0; j < n; j++) { bb[pos[j]] = B[j]; if (x0) x[pos[j]] = x0[j]; }
  if (x0) { apply(x.data(), q.data(), nullptr); for (i64 i = 0; i < N; i++) r[i] = bb[i] - q[i]; } else r = bb;
  bn = std::sqrt(vdot(N, bb.data(), bb.data())); if (!(bn > 0)) bn = 1;
  res = std::sqrt(vdot(N, r.data(), r.data())) / bn; it = 0; stuck = false;
  smooth(r.data(), z.data()); if (coarse) lift(r.data(), z.data()); p = z; rz = vdot(N, r.data(), z.data());
}
i64 Cg::run(i64 steps, double tol, double *hist) {
  const i64 N = nb * b, g = 1 << 14, m = (N + g - 1) / g; i64 k = 0; std::vector<double> s(m);
  while (k < steps && res > tol && !stuck) {
    double pq; apply(p.data(), q.data(), &pq);
    if (!(pq > 0)) { stuck = true; break; }
    const double al = rz / pq;
    chunks(N, g, [&](i64 a, i64 e) { kern().axpy(e - a, al, &p[a], &x[a]); kern().axpy(e - a, -al, &q[a], &r[a]); s[a / g] = kern().dot(e - a, &r[a], &r[a]); });
    double rr = 0; for (double v : s) rr += v;
    res = std::sqrt(rr) / bn; hist[k++] = res; it++;
    if (res <= tol) break;
    smooth(r.data(), z.data()); if (coarse) lift(r.data(), z.data());
    const double n1 = vdot(N, r.data(), z.data()), be = n1 / rz; rz = n1;
    chunks(N, g, [&](i64 a, i64 e) { for (i64 i = a; i < e; i++) p[i] = z[i] + be * p[i]; });
  }
  return k;
}
void Cg::answer(double *X) { for (i64 j = 0; j < n; j++) X[j] = x[pos[j]]; }
}  // namespace cw
