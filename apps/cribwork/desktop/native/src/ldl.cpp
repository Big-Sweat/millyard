#include "ldl.h"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <limits>
#if defined(_WIN32)
#include <malloc.h>
#include <windows.h>
#else
#include <sys/mman.h>
#ifndef MAP_ANON
#define MAP_ANON MAP_ANONYMOUS
#endif
#endif
namespace cw {
/* Large blocks come straight from the operating system. Inside Electron the ordinary allocator is Chromium's, which has a limit of about 2 GB
   a block and ends the whole process when it can't give one. A 64-byte header in front remembers the size (0 = came from the ordinary one). */
static const size_t DIRECT = (size_t)16 << 20;
void *bigAlloc(size_t bytes) {
  if (!bytes) bytes = 64;
  const size_t all = bytes + 64;
  char *p;
  if (all >= DIRECT) {
#ifdef _WIN32
    p = (char *)VirtualAlloc(nullptr, all, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!p) return nullptr;
#else
    void *m = mmap(nullptr, all, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (m == MAP_FAILED) return nullptr;
    p = (char *)m;
#endif
    *(size_t *)p = all;
    return p + 64;
  }
#ifdef _WIN32
  p = (char *)_aligned_malloc(all, 64);
#else
  void *m = nullptr; p = posix_memalign(&m, 64, all) ? nullptr : (char *)m;
#endif
  if (!p) return nullptr;
  *(size_t *)p = 0;
  return p + 64;
}
void bigFree(void *q) {
  if (!q) return;
  char *p = (char *)q - 64; const size_t all = *(size_t *)p;
#ifdef _WIN32
  if (all) VirtualFree(p, 0, MEM_RELEASE); else _aligned_free(p);
#else
  if (all) munmap(p, all); else std::free(p);
#endif
}
double *Buf::need(size_t m) { if (m > n) { bigFree(p); p = static_cast<double *>(bigAlloc(m * 8)); n = p ? m : 0; if (!p) throw std::bad_alloc(); } return p; }
namespace {
double *packBuf() { thread_local Buf b; return b.need(KB * (NB + 32) + 64); }
double workOf(double w, double h) { return w * h * h; }
}  // namespace

void Symbolic::finish() {
  first.resize(ns); own.resize(ns); sub.assign(ns, 0); snCol.resize(n); iperm.resize(n);
  for (i64 i = 0; i < n; i++) iperm[perm[i]] = (int)i;
  for (i64 s = 0; s < ns; s++) { first[s] = (int)s; for (int c = fc[s]; c < fc[s + 1]; c++) snCol[c] = (int)s; }
  for (i64 s = 0; s < ns; s++) {
    const double w = fc[s + 1] - fc[s], h = w + (double)(rp[s + 1] - rp[s]);
    own[s] = workOf(w, h); sub[s] += own[s];
    const int p = spar[s];
    if (p >= 0) { sub[p] += sub[s]; if (first[s] < first[p]) first[p] = first[s]; }
  }
}

Ldl::Ldl(std::shared_ptr<const Symbolic> S_, int z_) : S(S_), z(z_) {
  L = static_cast<double *>(bigAlloc((size_t)S->size * 8 * z));
  if (!L) throw std::bad_alloc();
  head.reset(new std::atomic<int>[S->ns]); kids.reset(new std::atomic<int>[S->ns]);
  next.resize(S->ns); lpos.resize(S->ns); force.assign(S->n, 0); s.resize(S->n);
  for (i64 i = 0; i < S->ns; i++) total += S->own[i];
}
Ldl::~Ldl() { bigFree(L); }

/* cut the elimination tree: subtrees small enough to give each thread a few, and the supernodes above them */
void Ldl::makePlan() {
  const int T = threads();
  if (plan.T == T) return;
  plan = Plan(); plan.T = T; plan.isTop.assign(S->ns, 0);
  if (T < 2 || total < 2e6) { plan.sub.push_back({0, S->ns}); return; }
  std::vector<std::vector<int>> kid(S->ns); std::vector<int> open, out;
  for (i64 i = 0; i < S->ns; i++) if (S->spar[i] >= 0) kid[S->spar[i]].push_back((int)i); else open.push_back((int)i);
  const double lim = total / (4.0 * T);
  while (!open.empty()) {
    const int r = open.back(); open.pop_back();
    if (S->sub[r] <= lim || (kid[r].empty() && S->own[r] < 3e7)) { out.push_back(r); continue; }
    plan.isTop[r] = 1; plan.top.push_back(r);
    for (int c : kid[r]) open.push_back(c);
  }
  std::sort(plan.top.begin(), plan.top.end());
  std::sort(out.begin(), out.end(), [&](int a, int b) { return S->sub[a] != S->sub[b] ? S->sub[a] > S->sub[b] : a < b; });
  for (int r : out) plan.sub.push_back({S->first[r], (i64)r + 1});
}

/* ---------- values ---------- */
void Ldl::clear() { const i64 N = S->size * z; chunks(N, 1 << 18, [&](i64 a, i64 b) { std::memset(L + a, 0, (size_t)(b - a) * 8); }); }

void Ldl::scatter(const int *ptr, const double *a, int im) {
  const Symbolic &Y = *S; const double *sc = s.data();
  chunks(Y.ng, 2048, [&](i64 g0, i64 g1) {
    for (i64 g = g0; g < g1; g++) {
      const i64 j0 = Y.gs[g]; const int m = Y.vw[g], ig = Y.inv[g], sg = Y.snOf[ig]; const i64 cg = Y.eqAt[ig] - Y.fc[sg], wg = Y.fc[sg + 1] - Y.fc[sg];
      for (int c = 0; c < m; c++) {
        const i64 j = j0 + c; const double sj = sc[j]; i64 p = ptr[j], q = Y.px[sg] + (cg + c) * wg + cg + c;
        for (int r = c; r < m; r++, p++, q += wg) L[z * q + im] = a[p] * sj * sc[j0 + r];
        for (i64 e = Y.lp[g]; e < Y.lp[g + 1]; e++) {
          const int h = Y.li[e], mh = Y.vw[h], ih = Y.inv[h]; const i64 i0 = Y.gs[h];
          if (ih > ig) { q = Y.px[sg] + Y.bpos[e] * wg + cg + c; for (int r = 0; r < mh; r++, p++, q += wg) L[z * q + im] = a[p] * sj * sc[i0 + r]; }
          else { const int sh = Y.snOf[ih]; const i64 wh = Y.fc[sh + 1] - Y.fc[sh]; q = Y.px[sh] + ((i64)Y.bpos[e] + c) * wh + Y.eqAt[ih] - Y.fc[sh]; for (int r = 0; r < mh; r++, p++, q++) L[z * q + im] = a[p] * sj * sc[i0 + r]; }
        }
      }
    }
  });
}

/* symmetric scaling by powers of two, then the entries into their panels */
void Ldl::load(const int *ptr, const int *idx, const double *a, const double *ai) {
  const i64 n = S->n; const double inf = std::numeric_limits<double>::infinity();
  auto p2 = [](double v) { return std::ldexp(1.0, -(int)std::floor(std::log2(v) / 2 + 0.5)); };
  std::atomic<bool> bad{false};
  chunks(n, 1 << 14, [&](i64 b, i64 e) {
    bool no = false;
    for (i64 j = b; j < e; j++) { double d = std::fabs(a[ptr[j]]); if (ai) d = std::max(d, std::fabs(ai[ptr[j]])); if (d > 0 && d < inf) s[j] = p2(d); else { s[j] = 0; no = true; } }
    if (no) bad = true;
  });
  std::atomic<bool> big{false};
  if (!bad) chunks(n, 1 << 12, [&](i64 b, i64 e) { double m = 0; for (i64 j = b; j < e; j++) { const double sj = s[j]; for (i64 p = ptr[j] + 1; p < ptr[j + 1]; p++) { const double v = std::fabs(a[p] * sj * s[idx[p]]); if (v > m) m = v; } } if (m > 8) big = true; });
  if (bad || big) { /* weak or missing diagonal: scale by the largest entry of each row instead */
    std::fill(s.begin(), s.end(), 1.0);
    std::vector<double> r(n);
    for (int it = 0; it < 6; it++) {
      std::fill(r.begin(), r.end(), 0.0);
      for (i64 j = 0; j < n; j++) for (i64 p = ptr[j]; p < ptr[j + 1]; p++) { const int i = idx[p]; double v = std::fabs(a[p]); if (ai) v = std::max(v, std::fabs(ai[p])); v *= s[j] * s[i]; if (v > r[j]) r[j] = v; if (v > r[i]) r[i] = v; }
      for (i64 j = 0; j < n; j++) if (r[j] > 0) s[j] *= p2(r[j]);
    }
  }
  if (!fresh) std::fill(force.begin(), force.end(), (unsigned char)0);
  fresh = false;
  clear();
  scatter(ptr, a, 0);
  if (ai) scatter(ptr, ai, 1);
}

/* ---------- one supernode ---------- */
double Ldl::pivot(Runner &R, double d, i64 col) {
  const double a = std::fabs(d);
  if (a < R.minp) R.minp = a;
  if (a != a) R.nan = true;
  /* always replaced by a positive number: neg stays the inertia of a matrix next to A, and noise is never counted */
  if (!(a > tol) || force[col]) { R.tiny.push_back((int)col); return pert; }
  if (d < 0) R.neg++;
  return d;
}

/* the updates of all waiting supernodes that land in columns jc0..jc1-1, rows jr0..jr1-1 of this panel */
void Ldl::tile(i64 sn, const std::vector<int> &list, const std::vector<i64> &p2, const int *map, i64 jc0, i64 jc1, i64 jr0, i64 jr1) {
  const Symbolic &Y = *S; const Kern &k = kern();
  const int c0 = Y.fc[sn], c1 = Y.fc[sn + 1]; const i64 w = c1 - c0, nr = w + Y.rp[sn + 1] - Y.rp[sn]; const int *rs = Y.rows.data() + Y.rp[sn];
  double *P = L + z * Y.px[sn], *pk = packBuf(), dd[KB + 2];
  thread_local std::vector<int> rel, crel;
  auto global = [&](i64 j) { return j < w ? c0 + (int)j : j < nr ? rs[j - w] : std::numeric_limits<int>::max(); };
  const int g0 = global(jr0), g1 = global(jr1); const bool whole = !jc0 && jc1 == w && !jr0 && jr1 == nr;
  const i64 nbc = NB / z, kbc = KB / z;
  for (size_t t = 0; t < list.size(); t++) {
    if (!whole && halted()) return;
    const int d = list[t]; const int *rd = Y.rows.data() + Y.rp[d], *e1 = rd + lpos[d], *e2 = rd + p2[t], *e3 = rd + (Y.rp[d + 1] - Y.rp[d]);
    const int *a0 = e1, *a1 = e2, *b0 = e1, *b1 = e3;
    if (!whole) {
      a0 = std::lower_bound(e1, e2, c0 + (int)jc0); a1 = std::lower_bound(a0, e2, c0 + (int)jc1); if (a0 == a1) continue;
      b0 = std::lower_bound(a0, e3, g0); b1 = std::lower_bound(b0, e3, g1); if (b0 == b1) continue;
    }
    const i64 dw = Y.fc[d + 1] - Y.fc[d], lda = dw * z, n = a1 - a0, m = b1 - b0;
    const double *Pd = L + z * Y.px[d], *rowsD = Pd + dw * lda;
    if ((i64)rel.size() < m) rel.resize(m + 64);
    if ((i64)crel.size() < n) crel.resize(n + 64);
    for (i64 i = 0; i < n; i++) crel[i] = a0[i] - c0;
    for (i64 i = 0; i < m; i++) rel[i] = b0[i] < c1 ? b0[i] - c0 : map[b0[i]];
    const bool contig = crel[n - 1] - crel[0] == n - 1;
    for (i64 k0 = 0; k0 < dw; k0 += kbc) {
      const i64 kk = std::min(kbc, dw - k0);
      for (i64 q = 0; q < kk; q++) { const double *e = Pd + (k0 + q) * (lda + z); dd[q * z] = e[0]; if (z == 2) dd[2 * q + 1] = e[1]; }
      for (i64 j0 = 0; j0 < n; j0 += nbc) {
        const i64 jn = std::min(nbc, n - j0), lead = (b0 - a0), i0 = lead < j0 ? j0 - lead : 0; /* rows above the diagonal are not wanted */
        if (i0 >= m) break;
        k.packB(rowsD + (a0 - rd + j0) * lda + k0 * z, lda, jn * z, kk * z, dd, z == 2, pk);
        k.update(rowsD + (b0 - rd + i0) * lda + k0 * z, lda, m - i0, pk, jn * z, kk * z, contig ? P + (crel[0] + j0) * z : P, w * z, rel.data() + i0, contig ? nullptr : crel.data() + j0, lead + i0 - j0, z == 2);
      }
    }
  }
}

/* dense L D L' of one panel: w columns, nr rows, stride w */
void Ldl::panel(Runner &R, double *P, i64 w, i64 nr, i64 col0, bool many) {
  const Kern &K = kern(); const int cz = z == 2; const i64 ldp = w * z, nbc = NB / z, tbc = TB / z, kbc = KB / z;
  double *D = R.dg.need((size_t)w * z + 8), *pk = packBuf(), *tbp = R.tbp.need(NB * (NB + 32) + 64);
  auto up4 = [&](i64 v) { return (v + K.NR - 1) / K.NR * K.NR; };
  for (i64 b0 = 0; b0 < w; b0 += nbc) {
    const i64 b1 = std::min(w, b0 + nbc), bw = b1 - b0; double *Rw = P + b0 * ldp;
    if (halted()) return;
    if (b0 && !many) {
      for (i64 k0 = 0; k0 < b0; k0 += kbc) { const i64 kk = std::min(kbc, b0 - k0); K.packB(Rw + k0 * z, ldp, bw * z, kk * z, D + k0 * z, cz, pk); K.update(Rw + k0 * z, ldp, nr - b0, pk, bw * z, kk * z, Rw + b0 * z, ldp, nullptr, nullptr, 0, cz); }
    } else if (b0) {
      const i64 wide = up4(bw * z); double *big = R.big.need((size_t)(wide * b0 * z) + 64);
      par((b0 + kbc - 1) / kbc, [&](i64 q) { const i64 k0 = q * kbc, kk = std::min(kbc, b0 - k0); K.packB(Rw + k0 * z, ldp, bw * z, kk * z, D + k0 * z, cz, big + wide * k0 * z); });
      const i64 rows = nr - b0, least = (i64)(1.5e6 / (2.0 * bw * z * b0 * z)) + 1, grain = std::max<i64>(K.MR * 2, (std::max(least, rows / (6 * threads()) + 1) + K.MR - 1) / K.MR * K.MR);
      chunks(rows, grain, [&](i64 i, i64 e) { double *A = Rw + i * ldp; for (i64 k0 = 0; k0 < b0; k0 += kbc) K.update(A + k0 * z, ldp, e - i, big + wide * k0 * z, bw * z, std::min(kbc, b0 - k0) * z, A + b0 * z, ldp, nullptr, nullptr, i, cz); });
    }
    /* the block on the diagonal; the packed pieces are kept for the rows below */
    i64 at[NB / 4 + 2], used = 0;
    for (i64 j0 = b0; j0 < b1; j0 += tbc) {
      const i64 j1 = std::min(b1, j0 + tbc), tw = j1 - j0; double *Q = P + j0 * ldp, *T = Q + j0 * z; at[(j0 - b0) / tbc] = used;
      if (j0 > b0) { K.packB(Q + b0 * z, ldp, tw * z, (j0 - b0) * z, D + b0 * z, cz, tbp + used); K.update(Q + b0 * z, ldp, b1 - j0, tbp + used, tw * z, (j0 - b0) * z, T, ldp, nullptr, nullptr, 0, cz); used += up4(tw * z) * (j0 - b0) * z; }
      if (!cz) for (i64 j = 0; j < tw; j++) {
        double *tj = T + j * ldp, d = tj[j];
        for (i64 k = 0; k < j; k++) { const double l = tj[k] / D[j0 + k]; d -= l * tj[k]; tj[k] = l; }
        D[j0 + j] = tj[j] = pivot(R, d, col0 + j0 + j);
        for (i64 i = j + 1; i < tw; i++) { double *ti = T + i * ldp, v = ti[j]; for (i64 k = 0; k < j; k++) v -= ti[k] * tj[k]; ti[j] = v; }
      }
      else for (i64 j = 0; j < tw; j++) {
        double *tj = T + j * ldp, *d = tj + 2 * j;
        for (i64 k = 0; k < j; k++) { const double *e = D + 2 * (j0 + k), g = 1 / (e[0] * e[0] + e[1] * e[1]), a = tj[2 * k], b = tj[2 * k + 1], lr = (a * e[0] + b * e[1]) * g, li = (b * e[0] - a * e[1]) * g; d[0] -= lr * a - li * b; d[1] -= lr * b + li * a; tj[2 * k] = lr; tj[2 * k + 1] = li; }
        const double m = std::sqrt(d[0] * d[0] + d[1] * d[1]);
        if (m < R.minp) R.minp = m;
        if (m != m) R.nan = true;
        if (!(m > tol)) { R.tiny.push_back((int)(col0 + j0 + j)); d[0] = pert; d[1] = 0; }
        D[2 * (j0 + j)] = d[0]; D[2 * (j0 + j) + 1] = d[1];
        for (i64 i = j + 1; i < tw; i++) { double *ti = T + i * ldp, sr = ti[2 * j], si = ti[2 * j + 1]; for (i64 k = 0; k < j; k++) { const double a = ti[2 * k], b = ti[2 * k + 1], lr = tj[2 * k], li = tj[2 * k + 1]; sr -= a * lr - b * li; si -= a * li + b * lr; } ti[2 * j] = sr; ti[2 * j + 1] = si; }
      }
      if (j1 < b1) K.trsm(T, w, tw, T + tw * ldp, w, b1 - j1, cz);
    }
    auto below = [&](i64 i, i64 e) {
      double *X = P + (b1 + i) * ldp;
      for (i64 j0 = b0; j0 < b1; j0 += tbc) {
        const i64 tw = std::min(b1, j0 + tbc) - j0;
        if (j0 > b0) K.update(X + b0 * z, ldp, e - i, tbp + at[(j0 - b0) / tbc], tw * z, (j0 - b0) * z, X + j0 * z, ldp, nullptr, nullptr, -1, cz);
        K.trsm(P + j0 * (ldp + z), w, tw, X + j0 * z, w, e - i, cz);
      }
    };
    /* pieces that stay in the cache while they pass all inner blocks */
    const i64 rest = nr - b1, grain = 16 * 12;
    if (many) chunks(rest, grain, below); else for (i64 i = 0; i < rest; i += grain) below(i, std::min(rest, i + grain));
  }
}

void Ldl::process(i64 sn, Runner &R) {
  const Symbolic &Y = *S; const int c0 = Y.fc[sn], c1 = Y.fc[sn + 1]; const i64 w = c1 - c0, nb = Y.rp[sn + 1] - Y.rp[sn], nr = w + nb; const int *rs = Y.rows.data() + Y.rp[sn];
  R.list.clear(); R.p2.clear();
  for (int d = head[sn].load(std::memory_order_acquire); d >= 0; d = next[d]) R.list.push_back(d);
  std::sort(R.list.begin(), R.list.end()); /* a fixed order, so the result is the same on any number of threads */
  double cost = 0;
  for (int d : R.list) {
    const int *rd = Y.rows.data() + Y.rp[d]; const i64 dnb = Y.rp[d + 1] - Y.rp[d], p1 = lpos[d]; i64 p = p1 + 1;
    while (p < dnb && rd[p] < c1) p++;
    R.p2.push_back(p); cost += 2.0 * (double)(p - p1) * (double)(dnb - p1) * (Y.fc[d + 1] - Y.fc[d]);
  }
  const int T = plan.T;
  if (!R.list.empty()) {
    if (R.map.empty()) R.map.resize(Y.n);
    for (i64 i = 0; i < nb; i++) R.map[rs[i]] = (int)(w + i);
    if (T > 1 && plan.isTop[sn] && cost * z * z > 2e7) {
      struct Tl { i64 c0, c1, r0, r1; }; std::vector<Tl> ts;
      const i64 cw = std::max<i64>(48, (w / (T + 1) + 48) / 48 * 48), rh = std::max<i64>(192, (nr / 5 + 48) / 48 * 48);
      for (i64 a = 0; a < w; a += cw) for (i64 r = a; r < nr; r += rh) ts.push_back({a, std::min(w, a + cw), r, std::min(nr, r + rh)});
      par((i64)ts.size(), [&](i64 i) { const Tl &t = ts[i]; tile(sn, R.list, R.p2, R.map.data(), t.c0, t.c1, t.r0, t.r1); });
    } else tile(sn, R.list, R.p2, R.map.data(), 0, w, 0, nr);
    for (size_t t = 0; t < R.list.size(); t++) { const int d = R.list[t]; if (R.p2[t] < Y.rp[d + 1] - Y.rp[d]) { lpos[d] = (int)R.p2[t]; push(Y.snCol[Y.rows[Y.rp[d] + R.p2[t]]], d); } }
  }
  panel(R, L + z * Y.px[sn], w, nr, c0, T > 1 && plan.isTop[sn] && Y.own[sn] * z * z > 1.5e7);
  if (nb) { lpos[sn] = 0; push(Y.snCol[rs[0]], (int)sn); }
}

void Ldl::factor(double tol_, double pert_) {
  tol = tol_; pert = pert_; neg = 0; tiny.clear(); minp = std::numeric_limits<double>::infinity(); nan = cancelled = false; done = 0; flops = 0;
  const Symbolic &Y = *S; makePlan();
  for (i64 i = 0; i < Y.ns; i++) { head[i].store(-1, std::memory_order_relaxed); kids[i].store(0, std::memory_order_relaxed); }
  for (i64 i = 0; i < Y.ns; i++) if (Y.spar[i] >= 0) kids[Y.spar[i]].fetch_add(1, std::memory_order_relaxed);
  const int T = plan.T;
  while ((int)crew.size() < T) crew.emplace_back(new Runner);
  for (auto &r : crew) { r->neg = 0; r->minp = minp; r->nan = false; r->tiny.clear(); }
  std::mutex mu; std::vector<int> ready; std::atomic<i64> left{(i64)(plan.sub.size() + plan.top.size())}; std::atomic<size_t> nextSub{0}; std::atomic<bool> oom{false};
  for (int t : plan.top) if (!kids[t].load()) ready.push_back(t);
  auto tell = [&](double f) { double o = flops.load(std::memory_order_relaxed); while (!flops.compare_exchange_weak(o, o + f)) {} done.store(std::min(1.0, (o + f) / total), std::memory_order_relaxed); };
  auto finished = [&](i64 s) { const int p = Y.spar[s]; if (p >= 0 && plan.isTop[p] && kids[p].fetch_sub(1) == 1) { std::lock_guard<std::mutex> g(mu); ready.push_back(p); } left.fetch_sub(1); };
  par(T, [&](i64 r) {
    Runner &R = *crew[r]; int idle = 0;
    while (left.load() > 0 && !halted() && !oom) {
      int t = -1;
      { std::lock_guard<std::mutex> g(mu); if (!ready.empty()) { size_t b = 0; for (size_t i = 1; i < ready.size(); i++) if (Y.sub[ready[i]] > Y.sub[ready[b]]) b = i; t = ready[b]; ready[b] = ready.back(); ready.pop_back(); } }
      try {
        if (t >= 0) { process(t, R); tell(Y.own[t]); finished(t); idle = 0; continue; }
        const size_t q = nextSub.fetch_add(1);
        if (q < plan.sub.size()) {
          const Run u = plan.sub[q]; double f = 0;
          for (i64 s = u.a; s < u.b; s++) { process(s, R); f += Y.own[s]; if (f > 2e8) { tell(f); f = 0; if (halted()) return; } }
          tell(f); finished(u.b - 1); idle = 0; continue;
        }
      } catch (const std::bad_alloc &) { oom = true; return; }
      if (help()) { idle = 0; continue; }
      if (++idle < 200) relax(); else nap();
    }
  });
  if (oom) throw std::bad_alloc();
  cancelled = halted();
  for (auto &r : crew) { neg += r->neg; if (r->minp < minp) minp = r->minp; nan = nan || r->nan; tiny.insert(tiny.end(), r->tiny.begin(), r->tiny.end()); }
  std::sort(tiny.begin(), tiny.end());
}

/* A small pivot is either a slender but sound structure or a rigid motion drowned in rounding. Its null vector tells: x = L^-T e_j has
   x'Ax = pivot, and rounding alone gives about 1e-16 x'x. */
void Ldl::suspects() {
  const Symbolic &Y = *S; struct C { int j; double d; i64 s; }; std::vector<C> cand; i64 ng = 0;
  for (i64 s = 0; s < Y.ns; s++) { const i64 w = Y.fc[s + 1] - Y.fc[s]; const double *p = L + Y.px[s]; for (i64 i = 0; i < w; i++, p += w + 1) { const double d = *p; if (std::fabs(d) < 1e-6 && d != 1e-8) { cand.push_back({Y.fc[s] + (int)i, d, s}); if (d < 0) ng++; } } }
  if (cand.empty() || ng != neg) return; /* truly indefinite: a small pivot says nothing there */
  std::stable_sort(cand.begin(), cand.end(), [](const C &a, const C &b) { return std::fabs(a.d) < std::fabs(b.d); });
  if (cand.size() > 600) cand.resize(600);
  std::vector<char> hit(cand.size(), 0);
  shares((i64)cand.size(), 1, [&](i64, i64 a, i64 b) {
    std::vector<double> v(Y.n), tmp((size_t)Y.maxB + 8);
    for (i64 q = a; q < b; q++) {
      const C &c = cand[q]; const i64 c0 = Y.fc[Y.first[c.s]], c1 = Y.fc[c.s + 1];
      std::fill(v.begin() + c0, v.begin() + c1, 0.0); v[c.j] = 1;
      for (i64 s = c.s; s >= Y.first[c.s]; s--) { /* rows past this subtree hold zeros */ up(s, v.data(), 1, 4, false, tmp.data()); }
      if (std::fabs(c.d) < 6e-15 * kern().dot(c1 - c0, v.data() + c0, v.data() + c0)) hit[q] = 1;
    }
  });
  for (size_t q = 0; q < cand.size(); q++) if (hit[q]) { tiny.push_back(cand[q].j); force[cand[q].j] = 1; if (cand[q].d < 0) neg--; redo = true; }
  if (redo) std::sort(tiny.begin(), tiny.end());
}
/* before the first solve with a singular matrix: factor again with all vanishing pivots taken out at once */
void Ldl::again(const int *ptr, const int *idx, const double *a, const std::vector<int> &t) {
  (void)idx; const i64 keep = neg; const double mp = minp;
  for (int e : t) force[S->iperm[e]] = 1;
  std::vector<int> old = tiny; redo = false;
  clear(); scatter(ptr, a, 0); factor(2e-11, 1e-8);
  tiny.insert(tiny.end(), old.begin(), old.end()); std::sort(tiny.begin(), tiny.end()); tiny.erase(std::unique(tiny.begin(), tiny.end()), tiny.end());
  neg = keep; minp = mp;
}

/* ---------- solves ---------- */
/* L part of one supernode. Rows before column lim are updated in x, the others in out[map[row]] */
void Ldl::down(i64 sn, double *x, int K, bool many, double *tmp, i64 lim, const int *map, double *out) {
  const Symbolic &Y = *S; const Kern &k = kern(); const i64 w = Y.fc[sn + 1] - Y.fc[sn], nb = Y.rp[sn + 1] - Y.rp[sn], ldp = w * z, q = (i64)K * z; const int *r = Y.rows.data() + Y.rp[sn];
  const double *P = L + z * Y.px[sn]; double *y = x + q * Y.fc[sn];
  auto times = [&](const double *A, i64 m, i64 c, const double *v, double *o) { /* o = A v (one side), o = -A v (several) */
    if (z == 2) k.mvz(A, ldp, m, c, v, o); else if (K == 1) k.mv(A, ldp, m, c, v, o); else { std::memset(o, 0, (size_t)(m * q) * 8); k.mm(A, ldp, 1, m, c, v, o, K); }
  };
  const double sg = K == 1 ? -1 : 1; const i64 B = many ? 96 : 12;
  for (i64 b = 0; b < w; b += B) {
    const i64 e = std::min(w, b + B);
    if (b) {
      if (K > 1) { if (many) chunks(e - b, 12, [&](i64 a, i64 c) { k.mm(P + (b + a) * ldp, ldp, 1, c - a, b, y, y + (b + a) * K, K); }); else k.mm(P + b * ldp, ldp, 1, e - b, b, y, y + b * K, K); }
      else { double t[2 * 96]; auto f = [&](i64 a, i64 c) { times(P + (b + a) * ldp, c - a, b, y, t + a * q); }; if (many) chunks(e - b, 12, f); else f(0, e - b); for (i64 i = 0; i < (e - b) * q; i++) y[b * q + i] -= t[i]; }
    }
    for (i64 b2 = b; b2 < e; b2 += 12) { /* the small triangle */
      const i64 e2 = std::min(e, b2 + 12);
      if (b2 > b) { if (K > 1) k.mm(P + b2 * ldp + b, ldp, 1, e2 - b2, b2 - b, y + b * K, y + b2 * K, K); else { double t[24]; times(P + b2 * ldp + b * z, e2 - b2, b2 - b, y + b * q, t); for (i64 i = 0; i < (e2 - b2) * q; i++) y[b2 * q + i] -= t[i]; } }
      for (i64 i = b2 + 1; i < e2; i++) {
        const double *p = P + i * ldp; double *t = y + i * q;
        if (z == 2) for (i64 c = b2; c < i; c++) { const double u = y[2 * c], v = y[2 * c + 1]; t[0] -= p[2 * c] * u - p[2 * c + 1] * v; t[1] -= p[2 * c] * v + p[2 * c + 1] * u; }
        else for (i64 c = b2; c < i; c++) { const double l = p[c]; const double *v = y + c * K; for (int h = 0; h < K; h++) t[h] -= l * v[h]; }
      }
    }
  }
  if (!nb) return;
  P += w * ldp;
  if (many) { const i64 g = std::max<i64>(24, (30000 / (w * q) + 12) / 12 * 12); chunks(nb, g, [&](i64 a, i64 b) { times(P + a * ldp, b - a, w, y, tmp + a * q); }); } else times(P, nb, w, y, tmp);
  i64 i = 0; const double *t = tmp;
  if (q == 1) { for (; i < nb && r[i] < lim; i++) x[r[i]] -= t[i]; for (; i < nb; i++) out[map[r[i]]] -= t[i]; return; }
  for (; i < nb; i++, t += q) { double *o = r[i] < lim ? x + q * r[i] : out + q * map[r[i]]; for (i64 h = 0; h < q; h++) o[h] += sg * t[h]; }
}
/* D and L' part */
void Ldl::up(i64 sn, double *x, int K, int what, bool many, double *tmp) {
  const Symbolic &Y = *S; const Kern &k = kern(); const i64 w = Y.fc[sn + 1] - Y.fc[sn], nb = Y.rp[sn + 1] - Y.rp[sn], ldp = w * z, q = (i64)K * z; const int *r = Y.rows.data() + Y.rp[sn];
  const double *P = L + z * Y.px[sn], *P2 = P + w * ldp; double *y = x + q * Y.fc[sn];
  if (what & 2) for (i64 i = 0; i < w; i++) {
    const double *e = P + i * (ldp + z); double *t = y + i * q;
    if (z == 2) { const double g = 1 / (e[0] * e[0] + e[1] * e[1]), a = t[0], b = t[1]; t[0] = (a * e[0] + b * e[1]) * g; t[1] = (b * e[0] - a * e[1]) * g; }
    else if (K == 1) t[0] /= e[0]; else { const double g = 1 / e[0]; for (int h = 0; h < K; h++) t[h] *= g; }
  }
  auto minus = [&](const double *A, i64 m, i64 c, const double *v, double *o) { if (z == 2) k.mtvz(A, ldp, m, c, v, o); else if (K == 1) k.mtv(A, ldp, m, c, v, o); else k.mtm(A, ldp, m, c, v, o, K); };
  auto wide = [&](const double *A, i64 m, i64 c, const double *v, double *o) { const i64 g = std::max<i64>(24, (30000 / (m * q) + 24) / 24 * 24); if (many) chunks(c, g, [&](i64 a, i64 b) { minus(A + a * z, m, b - a, v, o + a * q); }); else minus(A, m, c, v, o); };
  if (nb) { if (q == 1) for (i64 i = 0; i < nb; i++) tmp[i] = x[r[i]]; else for (i64 i = 0; i < nb; i++) std::memcpy(tmp + i * q, x + q * r[i], (size_t)q * 8); wide(P2, nb, w, tmp, y); }
  const i64 B = many ? 96 : 12;
  for (i64 b = (w - 1) / B * B; b >= 0; b -= B) {
    const i64 e = std::min(w, b + B);
    for (i64 b2 = b + (e - b - 1) / 12 * 12; b2 >= b; b2 -= 12) {
      const i64 e2 = std::min(e, b2 + 12);
      for (i64 i = e2 - 1; i > b2; i--) {
        const double *p = P + i * ldp, *t = y + i * q;
        if (z == 2) for (i64 c = b2; c < i; c++) { y[2 * c] -= p[2 * c] * t[0] - p[2 * c + 1] * t[1]; y[2 * c + 1] -= p[2 * c] * t[1] + p[2 * c + 1] * t[0]; }
        else for (i64 c = b2; c < i; c++) { const double l = p[c]; double *v = y + c * K; for (int h = 0; h < K; h++) v[h] -= l * t[h]; }
      }
      if (b2 > b) minus(P + b2 * ldp + b * z, e2 - b2, b2 - b, y + b2 * q, y + b * q);
    }
    if (b) wide(P + b * ldp, e - b, b, y + b * q, y);
  }
}

void Ldl::solve(double *x, int K, int what) {
  const Symbolic &Y = *S; makePlan(); const i64 q = (i64)K * z; const int T = plan.T;
  while ((int)crew.size() < T) crew.emplace_back(new Runner);
  const size_t scratch = (size_t)(Y.maxB + 8) * q;
  if (plan.top.empty()) {
    double *tmp = crew[0]->tmp.need(scratch);
    if (what & 1) for (i64 s = 0; s < Y.ns; s++) down(s, x, K, false, tmp, Y.n, nullptr, nullptr);
    if (what & 4) for (i64 s = Y.ns; s-- > 0;) up(s, x, K, what, false, tmp);
    return;
  }
  const i64 ns = (i64)plan.sub.size(); auto big = [&](i64 s) { return (double)(Y.fc[s + 1] - Y.fc[s]) * (double)(Y.fc[s + 1] - Y.fc[s] + Y.rp[s + 1] - Y.rp[s]) * q > 60000; };
  std::vector<i64> at(ns + 1, 0);
  for (i64 t = 0; t < ns; t++) { const i64 r = plan.sub[t].b - 1; at[t + 1] = at[t] + (Y.rp[r + 1] - Y.rp[r]); }
  std::atomic<bool> oom{false}; std::atomic<i64> turn{0};
  auto each = [&](void (*body)(Ldl &, Runner &, i64, void *), void *c) { par(T, [&](i64 r) { try { for (;;) { const i64 t = turn.fetch_add(1); if (t >= ns) return; body(*this, *crew[r], t, c); } } catch (const std::bad_alloc &) { oom = true; } }); turn = 0; if (oom) throw std::bad_alloc(); };
  struct Ctx { double *x, *out; int K, what; i64 q; const std::vector<i64> *at; size_t scratch; } c = {x, nullptr, K, what, q, &at, scratch};
  Buf outs;
  double *tmp = crew[0]->w.need(scratch);
  if (what & 1) {
    c.out = outs.need((size_t)(at[ns] * q) + 8);
    each([](Ldl &F, Runner &R, i64 t, void *v) {
      const Ctx &c = *static_cast<Ctx *>(v); const Symbolic &Y = *F.S; const Run u = F.plan.sub[t]; const i64 root = u.b - 1; const int *rr = Y.rows.data() + Y.rp[root]; const i64 nb = Y.rp[root + 1] - Y.rp[root];
      if (R.map.empty()) R.map.resize(Y.n);
      double *o = c.out + (*c.at)[t] * c.q, *tmp = R.tmp.need(c.scratch); std::memset(o, 0, (size_t)(nb * c.q) * 8);
      for (i64 i = 0; i < nb; i++) R.map[rr[i]] = (int)i;
      for (i64 s = u.a; s < u.b; s++) F.down(s, c.x, c.K, false, tmp, Y.fc[u.b], R.map.data(), o);
    }, &c);
    for (i64 t = 0; t < ns; t++) { const i64 root = plan.sub[t].b - 1; const int *rr = Y.rows.data() + Y.rp[root]; const double *o = c.out + at[t] * q; for (i64 i = 0; i < at[t + 1] - at[t]; i++) for (i64 h = 0; h < q; h++) x[q * rr[i] + h] += o[i * q + h]; }
    for (int s : plan.top) down(s, x, K, big(s), tmp, Y.n, nullptr, nullptr);
  }
  if (what & 4) {
    for (size_t i = plan.top.size(); i-- > 0;) up(plan.top[i], x, K, what, big(plan.top[i]), tmp);
    each([](Ldl &F, Runner &R, i64 t, void *v) { const Ctx &c = *static_cast<Ctx *>(v); const Run u = F.plan.sub[t]; double *tmp = R.tmp.need(c.scratch); for (i64 s = u.b; s-- > u.a;) F.up(s, c.x, c.K, c.what, false, tmp); }, &c);
  }
}

void Ldl::solveMany(const double *const *b, double *const *x, i64 k) {
  const i64 n = S->n; const int *perm = S->perm.data(), W = kern().W; Buf v;
  for (i64 at = 0; at < k;) {
    const i64 left = k - at; const int K = left == 1 ? 1 : left > W ? 2 * W : W; const i64 m = std::min<i64>(K, left); double *y = v.need((size_t)(n * K) + 8);
    chunks(n, 8192, [&](i64 i0, i64 i1) { for (i64 i = i0; i < i1; i++) { const int e = perm[i]; const double g = s[e]; double *t = y + i * K; for (i64 h = 0; h < m; h++) t[h] = b[at + h][e] * g; for (i64 h = m; h < K; h++) t[h] = 0; } });
    solve(y, K);
    chunks(n, 8192, [&](i64 i0, i64 i1) { for (i64 i = i0; i < i1; i++) { const int e = perm[i]; const double g = s[e]; const double *t = y + i * K; for (i64 h = 0; h < m; h++) x[at + h][e] = t[h] * g; } });
    at += m;
  }
}
void Ldl::solveZ(const double *br, const double *bi, double *xr, double *xi) {
  const i64 n = S->n; const int *perm = S->perm.data(); Buf v; double *y = v.need((size_t)(2 * n) + 8);
  chunks(n, 8192, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { const int e = perm[i]; y[2 * i] = br[e] * s[e]; y[2 * i + 1] = bi ? bi[e] * s[e] : 0; } });
  solve(y, 1);
  chunks(n, 8192, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { const int e = perm[i]; xr[e] = y[2 * i] * s[e]; xi[e] = y[2 * i + 1] * s[e]; } });
}
}  // namespace cw
