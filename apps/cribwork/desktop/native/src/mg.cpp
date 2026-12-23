#define MSPACE mgSpaceBase
#define MTABLE mgBase
#include "mg_impl.h"
#include <algorithm>
#include <memory>
#include <string>
#include <vector>
namespace cw {
const MgKern &mgKern() {
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
  if (hasAvx2()) return mgAvx2;
#endif
  return mgBase;
}
namespace {
const i64 ROWS = 512, SLICES = ROWS / 32; /* a piece of work: enough to be worth handing out, small enough for the cache and for many cores */
Bag &bag() { thread_local Bag b; return b; }
/* chunks and par of pool.h for work that takes memory: a thread that can't get any says so after the job, instead of ending the process */
template <class F> void each(i64 n, F &&f) {
  std::atomic<bool> oom{false};
  cw::par(n, [&](i64 i) { if (oom.load(std::memory_order_relaxed)) return; try { f(i); } catch (const std::bad_alloc &) { oom = true; Bag &b = bag(); if (b.seen.n) std::memset(b.seen.p, 0xff, (size_t)b.seen.n * 4); } });
  if (oom) throw std::bad_alloc();
}
template <class F> void cut(i64 n, i64 grain, F &&f) { each((n + grain - 1) / grain, [&](i64 c) { const i64 a = c * grain; f(a, a + grain < n ? a + grain : n); }); }
/* sums of a list, piece by piece: at[i] = v(0) + .. + v(i-1), returns the whole */
template <class F> i64 scan(i64 n, int *at, F &&v) {
  const i64 g = 1 << 14, m = (n + g - 1) / g; std::vector<i64> s(m + 1, 0);
  cut(n, g, [&](i64 a, i64 b) { i64 t = 0; for (i64 i = a; i < b; i++) t += v(i); s[a / g + 1] = t; });
  for (i64 i = 0; i < m; i++) s[i + 1] += s[i];
  cut(n, g, [&](i64 a, i64 b) { i64 t = s[a / g]; for (i64 i = a; i < b; i++) { at[i] = (int)t; t += v(i); } });
  if (s[m] > 2147483000) throw std::bad_alloc(); /* places are 32-bit numbers, here as in the browser */
  at[n] = (int)s[m]; return s[m];
}
/* sorts on all cores: sorted pieces, then merges that are themselves cut into pieces */
void psort(uint64_t *a, i64 n) {
  const i64 g = 1 << 13; cut(n, g, [&](i64 b, i64 e) { std::sort(a + b, a + e); }); if (n <= g) return;
  Buf spare; uint64_t *from = a, *to = reinterpret_cast<uint64_t *>(spare.need((size_t)n));
  for (i64 w = g; w < n; w *= 2, std::swap(from, to)) cut(n, g, [&](i64 b, i64 e) { /* output places b .. e-1 */
    const i64 base = b / (2 * w) * (2 * w), na = std::min(w, n - base), nb = std::min(w, n - base - na); const uint64_t *A = from + base, *B = A + na;
    i64 k = b - base, lo = std::max<i64>(0, k - nb), hi = std::min(k, na); while (lo < hi) { const i64 m = (lo + hi) / 2; if (A[m] <= B[k - m - 1]) lo = m + 1; else hi = m; } /* how many of the first k come from A */
    i64 i = lo, j = k - lo; for (i64 q = b; q < e; q++) to[q] = j >= nb || (i < na && A[i] <= B[j]) ? A[i++] : B[j++]; });
  if (from != a) cut(n, 1 << 15, [&](i64 b, i64 e) { std::memcpy(a + b, from + b, (size_t)(e - b) * 8); });
}
}  // namespace

int *Ints::need(i64 m) {
  if (m <= n) return p;
  int *q = static_cast<int *>(bigAlloc((size_t)m * 4)); if (!q) throw std::bad_alloc();
  if (n) std::memcpy(q, p, (size_t)n * 4);
  std::memset(q + n, 0xff, (size_t)(m - n) * 4); bigFree(p); p = q; n = m; return p;
}
double *more(Buf &b, i64 used, i64 want) {
  if (want <= (i64)b.n) return b.p;
  double *q = static_cast<double *>(bigAlloc((size_t)want * 8)); if (!q) throw std::bad_alloc();
  if (used) std::memcpy(q, b.p, (size_t)used * 8);
  bigFree(b.p); b.p = q; b.n = (size_t)want; return q;
}
/* a table with a place for every pair while that is small, else a hash table */
void Bag::open() { flat = ng <= 512; if (!flat) mask = std::max<i64>(mask, 4095); const i64 m = flat ? ng * ng : mask + 1; tab.need(m); std::memset(tab.p, 0xff, (size_t)m * 4); nnz = 0; }
void Bag::wider(i64 hs) { /* cap goes with the size of a pair, so every piece starts from none */ const i64 c = std::max<i64>(nnz * 2, 1024); more(H, nnz * hs, c * hs); hi.need(c); hj.need(c); cap = std::min<i64>(std::min(hi.n, hj.n), (i64)H.n / hs); }
void Bag::rehash() {
  mask = 2 * mask + 1; tab.need(mask + 1); std::memset(tab.p, 0xff, (size_t)(mask + 1) * 4);
  for (i64 s = 0; s < nnz; s++) { uint32_t h = ((uint32_t)hi.p[s] * 73856093u ^ (uint32_t)hj.p[s] * 19349663u) & (uint32_t)mask; while (tab.p[h] >= 0) h = (h + 1) & (uint32_t)mask; tab.p[h] = (int)s; }
}

/* ================================================================ from equations to blocks */
static uint32_t spread(uint32_t v) { v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249; }
bool mgShape(i64 n, const int *ptr, const int *idx, const int *nodes, const uint8_t *dirs, const double *xyz, int bs, Out &o, Shape &S) {
  const i64 E = 1 << 13; S.n = n; S.bs = bs; S.ob = static_cast<int *>(o.take("ob", 0, n)); S.comp = static_cast<uint8_t *>(o.take("comp", 2, n)); std::vector<uint8_t> rot; std::vector<int> unitB, unitNode;
  if (bs == 1) { S.nb = S.nu = n; S.first = nullptr; cut(n, E, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) S.ob[i] = (int)i; }); }
  else { /* a block starts where the node, the kind of direction or the order of directions changes; turns join the moves of their node in one unit */
    auto starts = [&](i64 j) { return !j || nodes[j] != nodes[j - 1] || dirs[j] / 3 != dirs[j - 1] / 3 || dirs[j] <= dirs[j - 1]; };
    auto joins = [&](i64 j) { return j && nodes[j] == nodes[j - 1] && dirs[j - 1] < 3 && dirs[j] > 2; };
    const i64 m = (n + E - 1) / E; std::vector<i64> nb(m + 1, 0), nu(m + 1, 0);
    cut(n, E, [&](i64 a, i64 b) { i64 x = 0, y = 0; for (i64 j = a; j < b; j++) if (starts(j)) { x++; if (!joins(j)) y++; } nb[a / E + 1] = x; nu[a / E + 1] = y; });
    for (i64 i = 0; i < m; i++) { nb[i + 1] += nb[i]; nu[i + 1] += nu[i]; }
    S.nb = nb[m]; S.nu = nu[m]; S.first = static_cast<int *>(o.take("first", 0, S.nb + 1)); S.first[S.nb] = (int)n; rot.resize(S.nb); unitB.resize(S.nu + 1); unitNode.resize(S.nu); unitB[S.nu] = (int)S.nb;
    cut(n, E, [&](i64 a, i64 b) { i64 x = nb[a / E], y = nu[a / E]; for (i64 j = a; j < b; j++) { if (starts(j)) { if (!joins(j)) { unitB[y] = (int)x; unitNode[y++] = nodes[j]; } S.first[x] = (int)j; rot[x++] = dirs[j] > 2; } S.ob[j] = (int)x - 1; S.comp[j] = dirs[j] % 3; } });
  }
  const i64 nb = S.nb, nu = S.nu; if (nu >= 4194304) throw std::string("too many nodes");
  auto ub = [&](i64 u) { return bs == 1 ? (int)u : unitB[u]; }; auto nodeOf = [&](i64 u) { return bs == 1 ? (nodes ? nodes[u] : (int)u) : unitNode[u]; };
  /* the blocks below the diagonal of every block column, in the order JavaScript meets them, and where their numbers are */
  struct Part { std::vector<int> row, src, odd; };
  const i64 G = 1024, np = (nb + G - 1) / G; std::vector<Part> part(np); std::unique_ptr<std::atomic<int>[]> low(new std::atomic<int>[nb]); std::vector<int> own(nb); std::vector<int> wides(np, 0); std::atomic<bool> bad{false};
  cut(nb, E, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) low[i].store(0, std::memory_order_relaxed); });
  each(np, [&](i64 q) {
    Part &T = part[q]; std::vector<int> at; const i64 b1 = std::min(nb, (q + 1) * G); { const i64 a = bs == 1 ? q * G : S.first[q * G], e = bs == 1 ? b1 : S.first[b1]; T.row.reserve((size_t)(ptr[e] - ptr[a]) / (bs * bs) + 64); T.src.reserve(T.row.capacity()); }
    for (i64 b = q * G; b < b1; b++) {
      const size_t t0 = T.row.size();
      if (bs == 1) { for (int p = ptr[b] + 1; p < ptr[b + 1]; p++) { if (idx[p] <= idx[p - 1]) { bad = true; return; } T.row.push_back(idx[p]); T.src.push_back(p); low[idx[p]].fetch_add(1, std::memory_order_relaxed); } }
      else {
        const int j0 = S.first[b], j1 = S.first[b + 1], mc = j1 - j0, p0 = ptr[j0], L0 = ptr[j0 + 1] - p0; bool nest = L0 >= mc;
        for (int c = 0; c < mc; c++) { const int L = ptr[j0 + c + 1] - ptr[j0 + c]; if (L < 1 || idx[ptr[j0 + c]] != j0 + c) { bad = true; return; } if (nest && (L != L0 - c || (c && std::memcmp(idx + p0 + c, idx + ptr[j0 + c], (size_t)L * 4)))) nest = false; }
        for (int p = p0 + 1; p < p0 + L0; p++) if (idx[p] <= idx[p - 1]) { bad = true; return; }
        if (nest && idx[p0 + mc - 1] == j1 - 1) { /* the usual case: all columns of the block have the same rows */
          for (int p = p0 + mc; p < p0 + L0;) {
            const int I = S.ob[idx[p]], i0 = S.first[I], mr = S.first[I + 1] - i0; int k = 0; while (k < mr && p + k < p0 + L0 && idx[p + k] < i0 + mr) k++;
            T.row.push_back(I); if (k == mr) T.src.push_back(p); /* rising numbers inside i0 .. i0+mr-1, as many as there are: all of them */
            else { const int z = (int)T.odd.size() / 9; T.odd.resize(T.odd.size() + 9, -1); for (int c = 0, d = p; c < mc; d += ptr[j0 + c + 1] - ptr[j0 + c] - 1, c++) for (int h = 0; h < k; h++) T.odd[9 * z + 3 * S.comp[idx[p + h]] + S.comp[j0 + c]] = d + h; T.src.push_back(~z); }
            p += k;
          }
        } else for (int j = j0; j < j1; j++) for (int p = ptr[j]; p < ptr[j + 1]; p++) {
          if (p > ptr[j] && idx[p] <= idx[p - 1]) { bad = true; return; } const int I = S.ob[idx[p]]; if (I == b) continue; size_t k = t0; while (k < T.row.size() && T.row[k] != I) k++;
          if (k == T.row.size()) { T.row.push_back(I); T.src.push_back(~((int)T.odd.size() / 9)); T.odd.resize(T.odd.size() + 9, -1); }
          T.odd[9 * (i64)~T.src[k] + 3 * S.comp[idx[p]] + S.comp[j]] = p;
        }
        for (size_t k = t0; k < T.row.size(); k++) low[T.row[k]].fetch_add(1, std::memory_order_relaxed);
      }
      own[b] = (int)(T.row.size() - t0); wides[q] = std::max(wides[q], own[b]);
    }
  });
  if (bad) return false;
  S.wide = 0; for (int w : wides) S.wide = std::max(S.wide, w); auto length = [&](i64 b) { return own[b] + low[b].load(std::memory_order_relaxed); };
  /* units along a space-filling curve, those of two blocks first, then by row length inside windows of 1024 */
  Buf kb; uint64_t *key = reinterpret_cast<uint64_t *>(kb.need((size_t)nu + 1)); std::vector<int> ord(nu); auto two = [&](i64 u) { return bs == 3 && unitB[u + 1] - unitB[u] > 1; };
  if (xyz) {
    const i64 m = (nu + E - 1) / E; std::vector<double> lh(6 * m); cut(nu, E, [&](i64 a, i64 b) { double *q = &lh[a / E * 6]; for (int k = 0; k < 3; k++) { q[k] = 1e99; q[3 + k] = -1e99; } for (i64 u = a; u < b; u++) for (int k = 0; k < 3; k++) { const double v = xyz[3 * (i64)nodeOf(u) + k]; if (v < q[k]) q[k] = v; if (v > q[3 + k]) q[3 + k] = v; } });
    double lo[3] = {1e99, 1e99, 1e99}, hi[3] = {-1e99, -1e99, -1e99}; for (i64 i = 0; i < m; i++) for (int k = 0; k < 3; k++) { lo[k] = std::min(lo[k], lh[6 * i + k]); hi[k] = std::max(hi[k], lh[6 * i + 3 + k]); }
    const double h = 1023.99 / std::max(std::max(hi[0] - lo[0], hi[1] - lo[1]), std::max(hi[2] - lo[2], 1e-300)); auto cell = [&](double v) { return v >= 0 && v < 1024 ? spread((uint32_t)v) : 0u; };
    cut(nu, E, [&](i64 a, i64 b) { for (i64 u = a; u < b; u++) { const double *q = xyz + 3 * (i64)nodeOf(u); key[u] = (uint64_t)(uint32_t)(cell((q[0] - lo[0]) * h) | cell((q[1] - lo[1]) * h) << 1 | cell((q[2] - lo[2]) * h) << 2) << 22 | (uint64_t)u; } });
    psort(key, nu);
  } else cut(nu, E, [&](i64 a, i64 b) { for (i64 u = a; u < b; u++) key[u] = (uint64_t)u; });
  { const i64 m = (nu + E - 1) / E; std::vector<i64> t(m + 1, 0); cut(nu, E, [&](i64 a, i64 b) { i64 k = 0; for (i64 i = a; i < b; i++) k += two((i64)(key[i] & 4194303)); t[a / E + 1] = k; }); for (i64 i = 0; i < m; i++) t[i + 1] += t[i];
    S.n2 = t[m]; cut(nu, E, [&](i64 a, i64 b) { i64 k = t[a / E], s = S.n2 + a - k; for (i64 i = a; i < b; i++) { const i64 u = (i64)(key[i] & 4194303); ord[two(u) ? k++ : s++] = (int)u; } }); }
  const i64 n2 = S.n2;
  for (int side = 0; side < 2; side++) { const i64 from = side ? n2 : 0, to = side ? nu : n2; cut(to - from, 1024, [&](i64 a, i64 b) { uint32_t w[1024]; int old[1024]; const i64 m = b - a; for (i64 i = 0; i < m; i++) { old[i] = ord[from + a + i]; w[i] = (uint32_t)((2097151 - std::min(2097151, length(ub(old[i])))) << 10 | i); } std::sort(w, w + m); for (i64 i = 0; i < m; i++) ord[from + a + i] = old[w[i] & 1023]; }); }
  S.at = static_cast<int *>(o.take("at", 0, nb)); S.kind = static_cast<uint8_t *>(o.take("kind", 2, nb)); S.node = static_cast<int *>(o.take("node", 0, nu)); S.len = static_cast<int *>(o.take("len", 0, nb)); S.held = static_cast<uint8_t *>(o.take("held", 2, nb * bs)); S.pos = static_cast<uint32_t *>(o.take("pos", 1, n));
  S.back = static_cast<int *>(o.take("back", 0, nb)); S.rp = static_cast<int *>(o.take("rp", 0, nb + 1));
  cut(nu, E, [&](i64 a, i64 e) { for (i64 i = a; i < e; i++) { const i64 u = ord[i]; S.node[i] = nodeOf(u); i64 b1 = i < n2 ? 2 * i : i + n2; for (int b = ub(u); b < (bs == 1 ? (int)u + 1 : unitB[u + 1]); b++, b1++) { S.kind[b1] = bs == 3 ? rot[b] : 0; S.at[b] = (int)b1; S.back[b1] = b; S.len[b1] = length(b); } } });
  cut(nb * bs, 1 << 16, [&](i64 a, i64 b) { std::memset(S.held + a, 1, (size_t)(b - a)); });
  cut(n, E, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { S.pos[i] = (uint32_t)(bs * S.at[S.ob[i]] + S.comp[i]); S.held[S.pos[i]] = 0; } });
  const i64 total = scan(nb, S.rp, [&](i64 r) { return S.len[r]; }); S.blk = static_cast<int *>(o.take("blk", 0, total)); S.src = static_cast<int *>(o.take("src", 0, total));
  std::vector<int> oat(np + 1); const i64 odd = scan(np, oat.data(), [&](i64 q) { return (i64)part[q].odd.size() / 9; }); S.odd = static_cast<int *>(o.take("odd", 0, 9 * odd));
  /* a row holds what came from columns before it, sorted, and then its own column */
  std::unique_ptr<std::atomic<int>[]> cnt(new std::atomic<int>[nb]); cut(nb, E, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) cnt[i].store(0, std::memory_order_relaxed); });
  each(np, [&](i64 q) {
    const Part &T = part[q]; size_t k = 0; if (!T.odd.empty()) std::memcpy(S.odd + 9 * (i64)oat[q], T.odd.data(), T.odd.size() * 4);
    for (i64 b = q * G; b < std::min(nb, (q + 1) * G); b++) { i64 e = S.rp[S.at[b]] + low[b].load(std::memory_order_relaxed); for (int i = 0; i < own[b]; i++, k++, e++) { const int I = T.row[k], s = T.src[k] < 0 ? T.src[k] - oat[q] : T.src[k]; S.blk[e] = I; S.src[e] = s; const i64 f = S.rp[S.at[I]] + cnt[I].fetch_add(1, std::memory_order_relaxed); S.blk[f] = (int)b; S.src[f] = s; } }
  });
  cut(nb, ROWS, [&](i64 a, i64 e) {
    std::vector<uint64_t> w;
    for (i64 r = a; r < e; r++) { const int m = low[S.back[r]].load(std::memory_order_relaxed); int *B = S.blk + S.rp[r], *s = S.src + S.rp[r];
      if (m <= 48) { for (int i = 1; i < m; i++) { const int x = B[i], y = s[i]; int k = i - 1; for (; k >= 0 && B[k] > x; k--) { B[k + 1] = B[k]; s[k + 1] = s[k]; } B[k + 1] = x; s[k + 1] = y; } continue; }
      w.resize(m); for (int i = 0; i < m; i++) w[i] = (uint64_t)(uint32_t)B[i] << 32 | (uint32_t)s[i]; std::sort(w.begin(), w.end()); for (int i = 0; i < m; i++) { B[i] = (int)(w[i] >> 32); s[i] = (int)(uint32_t)w[i]; } }
  });
  return true;
}

double mgFine(const Shape &S, const int *ptr, const int *idx, const double *a, Level &L) {
  const i64 g = 1 << 14, m = (S.n + g - 1) / g; std::vector<double> t(m); std::vector<i64> k(m); cut(S.n, g, [&](i64 b, i64 e) { double s = 0; i64 c = 0; for (i64 i = b; i < e; i++) { const double v = a[ptr[i]]; if (v > 0) { s += v; c++; } } t[b / g] = s; k[b / g] = c; });
  double s = 0; i64 c = 0; for (i64 i = 0; i < m; i++) { s += t[i]; c += k[i]; } if (!(s > 0)) return 0;
  const FineJob F = {&S, ptr, idx, a, (double)c / s, &L}; const MgKern &K = mgKern(); cut((S.nb + 31) / 32, SLICES, [&](i64 b, i64 e) { K.fine(F, b, e); }); return F.scale;
}

/* inverse of a small symmetric positive matrix in place; false when it isn't positive. W: n x n scratch */
template <int N> static bool invertN(double *M, double *W) {
  for (int i = 0; i < N; i++) for (int j = 0; j <= i; j++) { double v = M[i * N + j]; for (int k = 0; k < j; k++) v -= W[i * N + k] * W[j * N + k]; if (j < i) W[i * N + j] = v / W[j * N + j]; else { if (!(v > 1e-13 * std::fabs(M[i * N + i])) || !(v > 0)) return false; W[i * N + i] = std::sqrt(v); } }
  double Y[N * N] = {0}; for (int i = 0; i < N; i++) { const double g = 1 / W[i * N + i]; for (int k = 0; k < i; k++) for (int j = 0; j <= k; j++) Y[i * N + j] -= W[i * N + k] * Y[k * N + j]; for (int j = 0; j < i; j++) Y[i * N + j] *= g; Y[i * N + i] = g; }
  for (int i = 0; i < N; i++) for (int j = 0; j <= i; j++) { double v = 0; for (int k = i; k < N; k++) v += Y[k * N + i] * Y[k * N + j]; M[i * N + j] = M[j * N + i] = v; }
  return true;
}
/* block-Jacobi: a 3x3 inverse per block, or 6x6 over the two blocks of a unit kept as two 3x3 per row */
void mgJacobi(Level &L) {
  const int dc = L.dc; if (L.bs == 1) { cut(L.nb, 1 << 14, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) L.I[i] = (float)(L.D[i] > 0 ? 1 / L.D[i] : 1); }); return; }
  cut(L.nb, ROWS, [&](i64 a, i64 e) {
    for (i64 r = a; r < e;) {
      const int w = r < 2 * L.n2 ? 2 : 1, m = 3 * w; double M[36] = {0}, W[36] = {0}, d[6];
      for (int q = 0; q < w; q++) { const double *D = L.D + 9 * (r + q); for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) M[(3 * q + i) * m + 3 * q + j] = 0.5 * (D[3 * i + j] + D[3 * j + i]); }
      if (w == 2) { const Slab &c = L.A.slab[L.A.of[r >> 5]]; const i64 p0 = c.sp[(r >> 5) - c.s0]; const int l = (int)(r & 31); for (int k = 0; k < L.A.len[r]; k++) if ((i64)c.cols[p0 + 32 * k + l] == r + 1) for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) { const i64 at = (p0 + 32 * k) * 9 + l + 32 * (3 * i + j); M[i * 6 + 3 + j] = M[(3 + j) * 6 + i] = L.A.wide ? c.d[at] : c.f[at]; } }
      for (int i = 0; i < m; i++) d[i] = M[i * m + i];
      if (!(w == 2 ? invertN<6>(M, W) : invertN<3>(M, W))) { std::memset(M, 0, sizeof M); for (int i = 0; i < m; i++) M[i * m + i] = d[i] > 0 ? 0.5 / d[i] : 1; }
      for (int q = 0; q < w; q++) { float *I = L.I + (r + q) * dc * 9; for (int p = 0; p < w; p++) for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) I[9 * p + 3 * i + j] = (float)M[(3 * q + i) * m + 3 * p + j]; for (int p = w * 9; p < dc * 9; p++) I[p] = 0; }
      r += w;
    }
  });
}

/* rigid moves and turns about the middle, in units of the model's size */
void mgModes(const Shape &S, const double *X, int nk, double *B) {
  const i64 g = 1 << 13; const int bs = S.bs; if (nk == 1) { cut(S.nb * bs, 1 << 15, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) B[i] = S.held[i] ? 0 : 1; }); return; }
  double c[3] = {0, 0, 0}, s = 1;
  if (X) {
    const i64 m = (S.nu + g - 1) / g; std::vector<double> t(3 * m, 0.0); cut(S.nu, g, [&](i64 a, i64 b) { double *q = &t[a / g * 3]; for (i64 u = a; u < b; u++) for (int k = 0; k < 3; k++) q[k] += X[3 * (i64)S.node[u] + k]; }); for (i64 i = 0; i < 3 * m; i++) c[i % 3] += t[i]; for (double &v : c) v /= (double)S.nu;
    std::vector<double> far(m, 0.0); cut(S.nu, g, [&](i64 a, i64 b) { double f = 0; for (i64 u = a; u < b; u++) for (int k = 0; k < 3; k++) f = std::max(f, std::fabs(X[3 * (i64)S.node[u] + k] - c[k])); far[a / g] = f; }); s = 0; for (double f : far) s = std::max(s, f); s = 1 / (s > 0 ? s : 1);
  }
  cut(S.nb, g, [&](i64 a, i64 e) {
    std::memset(B + 3 * a * nk, 0, (size_t)(3 * (e - a) * nk) * 8);
    for (i64 r = a; r < e; r++) {
      double *b = B + 3 * r * nk; const uint8_t *h = S.held + 3 * r;
      if (S.kind[r]) { if (nk == 6) for (int i = 0; i < 3; i++) b[i * 6 + 3 + i] = s; }
      else { for (int i = 0; i < 3; i++) b[i * nk + i] = 1; if (nk == 6) { const double *q = X + 3 * (i64)S.node[r < 2 * S.n2 ? r >> 1 : r - S.n2], x = (q[0] - c[0]) * s, y = (q[1] - c[1]) * s, z = (q[2] - c[2]) * s; b[4] = z; b[5] = -y; b[9] = -z; b[11] = x; b[15] = y; b[16] = -x; } }
      for (int i = 0; i < 3; i++) if (h[i]) std::memset(b + i * nk, 0, (size_t)nk * 8);
    }
  });
}

/* ================================================================ largest eigenvalue of D^-1 A: a few steps of conjugate gradients on a rough right-hand side */
double mgTop(const Level &L, int steps) {
  const i64 m = L.nb * L.bs, np = (L.nb + ROWS - 1) / ROWS; const int bs = L.bs; const MgKern &K = mgKern(); Buf mem; double *r = mem.need((size_t)(4 * (m + 8))), *z = r + m + 8, *p = z + m + 8, *q = p + m + 8; std::vector<double> part(np), al, be;
  auto all = [&](auto &&f) { cut(L.nb, ROWS, [&](i64 a, i64 b) { part[a / ROWS] = f(a, b); }); double s = 0; for (double v : part) s += v; return s; };
  double rz = 0, pq = 0, step = 0;
  for (int k = 0; k < steps; k++) {
    const double s = all([&](i64 a, i64 b) {
      if (!k) { /* the same rough vector on any number of cores: number i of the sequence x -> 16807 x mod 2^31 - 1 can be had directly */
        uint64_t seed = 7, f = 16807; for (i64 e = a * bs; e; e >>= 1) { if (e & 1) seed = seed * f % 2147483647u; f = f * f % 2147483647u; }
        for (i64 i = a * bs; i < b * bs; i++) { seed = seed * 16807 % 2147483647u; const double d = L.D[bs * bs * (i / bs) + (bs + 1) * (i % bs)]; r[i] = L.held && L.held[i] ? 0 : ((double)seed / 1073741824.0 - 1) * std::sqrt(std::max(0.0, d)); }
      }
      return K.relax(L, step, k ? q : nullptr, r, z, a, b); });
    if (!(s > 0)) break;
    const double b = k ? s / rz : 0; rz = s; cut(m, ROWS * 8, [&](i64 u, i64 e) { if (k) for (i64 i = u; i < e; i++) p[i] = z[i] + b * p[i]; else std::memcpy(p + u, z + u, (size_t)(e - u) * 8); }); for (int i = 0; i < 4; i++) p[m + i] = 0;
    pq = all([&](i64 a, i64 e) { return K.mul(L.A, L.D, p, q, a / 32, (e + 31) / 32); }); if (!(pq > 0)) break; step = rz / pq; al.push_back(step); be.push_back(b);
  }
  const int k = (int)al.size(); if (!k) return 1; std::vector<double> d(k), e(k); double lo = 0, hi = 0; for (int i = 0; i < k; i++) { d[i] = 1 / al[i] + (i ? be[i] / al[i - 1] : 0); e[i] = i ? std::sqrt(be[i]) / al[i - 1] : 0; }
  for (int i = 0; i < k; i++) hi = std::max(hi, d[i] + e[i] + (i + 1 < k ? e[i + 1] : 0));
  for (int t = 0; t < 40; t++) { const double x = (lo + hi) / 2; double v = 1; bool above = false; for (int i = 0; i < k; i++) { v = d[i] - x - (i ? e[i] * e[i] / v : 0); if (v > 0) { above = true; break; } if (v == 0) v = -1e-30; } if (above) lo = x; else hi = x; }
  return hi;
}

/* ================================================================ one level of coarsening */
void Ties::size(const Level &L) {
  i64 all = 0; { const i64 g = 1 << 14, m = (L.nb + g - 1) / g; std::vector<i64> s(m); cut(L.nb, g, [&](i64 a, i64 b) { i64 t = 0; for (i64 i = a; i < b; i++) t += L.A.len[i]; s[a / g] = t; }); for (i64 v : s) all += v; }
  total = all; char *p = reinterpret_cast<char *>(w.need((size_t)(L.nu + 1 + all + (L.nu + 7) / 8 + 1))); beg = reinterpret_cast<int *>(p); cnt = beg + L.nu + 1; si = cnt + L.nu + 1; st = reinterpret_cast<float *>(si + all); lone = reinterpret_cast<uint8_t *>(st + all);
  /* every unit gets as much room as its rows have entries */
  scan(L.nu, beg, [&](i64 u) { const i64 b = L.first(u); return L.A.len[b] + (u < L.n2 ? L.A.len[b + 1] : 0); });
}
void mgStrong(const Level &L, double theta, Ties &T) {
  if (!T.beg) T.size(L); const int bs = L.bs, bb = bs * bs; Buf gb; const i64 m = L.nb * bs; double *g = gb.need((size_t)m + 4); g[m] = g[m + 1] = 0; const double t2 = theta * theta * bs; const MgKern &K = mgKern();
  cut(m, 1 << 14, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { const double d = L.D[bb * (i / bs) + (bs + 1) * (i % bs)]; g[i] = d > 0 ? 1 / d : 1; } });
  cut((L.nb + 31) / 32, SLICES, [&](i64 s0, i64 s1) {
    Buf &W = bag().W;
    for (i64 s = s0; s < s1; s++) {
      const Slab &c = L.A.slab[L.A.of[s]]; const i64 p0 = c.sp[s - c.s0], wide = c.sp[s - c.s0 + 1] - p0; double *w = more(W, 0, wide + 32); K.pull(L.A, g, w, s); const uint32_t *cols = c.cols + p0;
      for (i64 r = 32 * s; r < std::min(L.nb, 32 * s + 32);) {
        const i64 u = L.unit(r); const int nr = u < L.n2 ? 2 : 1, k0 = T.beg[u]; int k = k0; double any = 0; int *si = T.si; float *sw = T.st;
        for (int q = 0; q < nr; q++, r++) for (int e = 0, l = (int)(r & 31), hint = k0; e < L.A.len[r]; e++) {
          const int v = (int)L.unit(cols[32 * e + l]); if (v == u) continue; const double x = w[32 * e + l]; any += x; if (x <= t2) continue; int f = k;
          if (L.n2) { for (f = hint; f < k && si[f] != v; f++) {} if (f == k) for (f = k0; f < k && si[f] != v; f++) {} } /* blocks of one neighbour count once, with the strongest */
          if (f < k) { if (x > sw[f]) sw[f] = (float)x; } else { si[k] = v; sw[k++] = (float)x; } hint = f;
        }
        T.cnt[u] = k - k0; T.lone[u] = any > 0 ? 0 : 1;
      }
    }
  });
}
/* one core, on purpose: who joins whom depends on who came before. The caller has the other cores do something else meanwhile */
i64 mgAggregate(i64 nu, const Ties &T, int *g) {
  const int *beg = T.beg, *cnt = T.cnt, *si = T.si; const float *sw = T.st; int na = 0; std::memset(g, 0xff, (size_t)nu * 4);
  for (i64 u = 0; u < nu; u++) { if (g[u] >= 0 || T.lone[u] || !cnt[u]) continue; const int *a = si + beg[u], *e = a + cnt[u]; const int *k = a; while (k < e && g[*k] < 0) k++; if (k < e) continue; g[u] = na; for (k = a; k < e; k++) g[*k] = na; na++; }
  std::vector<int> late; for (i64 u = 0; u < nu; u++) if (g[u] < 0) late.push_back((int)u);
  { std::vector<int> to(late.size(), -1); for (size_t i = 0; i < late.size(); i++) { const int u = late[i]; int b = -1; float w = 0; for (int k = beg[u]; k < beg[u] + cnt[u]; k++) if (g[si[k]] >= 0 && sw[k] > w * 1.00001f) { w = sw[k]; b = g[si[k]]; } to[i] = b; } for (size_t i = 0; i < late.size(); i++) if (to[i] >= 0) g[late[i]] = to[i]; }
  for (int u : late) { if (g[u] >= 0 || T.lone[u]) continue; g[u] = na; for (int k = beg[u]; k < beg[u] + cnt[u]; k++) if (g[si[k]] < 0) g[si[k]] = na; na++; }
  return na;
}
void mgMembers(i64 nu, i64 na, const int *g, int *ms, int *ls) {
  std::memset(ms, 0, (size_t)(na + 1) * 4); for (i64 u = 0; u < nu; u++) if (g[u] >= 0) ms[g[u] + 1]++; for (i64 a = 0; a < na; a++) ms[a + 1] += ms[a];
  std::vector<int> fill(ms, ms + na); for (i64 u = 0; u < nu; u++) if (g[u] >= 0) ls[fill[g[u]]++] = (int)u;
}
i64 mgTies(const Level &L, int steps, double &theta, double &top, int *g, int *ms, int *ls) {
  i64 na = 0; each(2, [&](i64 what) {
    if (!what) { top = mgTop(L, steps); return; }
    Ties T; for (int t = 0; t < 3; t++) { mgStrong(L, theta, T); na = mgAggregate(L.nu, T, g); if (na < 0.5 * L.nu) break; theta *= 0.3; } mgMembers(L.nu, na, g, ms, ls);
  });
  return na;
}
/* splits the near-null space B over the aggregates and makes it orthonormal there: Q is the unsmoothed transfer, R the near-null space one level up */
void mgTentative(const Level &L, i64 na, const int *ms, const int *ls, double *Q, double *R) {
  const int bs = L.bs, nk = L.nk; const Kern &K = kern();
  cut(na, 16, [&](i64 a0, i64 a1) {
    Buf &B = bag().W;
    for (i64 a = a0; a < a1; a++) {
      i64 m = 0; for (int k = ms[a]; k < ms[a + 1]; k++) m += bs * (ls[k] < L.n2 ? 2 : 1); double *W = more(B, 0, m * nk + 8), *T = R + a * nk * nk;
      auto rows = [&](auto &&f) { i64 t = 0; for (int k = ms[a]; k < ms[a + 1]; k++) { const i64 b = L.first(ls[k]) * bs; for (int i = 0; i < bs * (ls[k] < L.n2 ? 2 : 1); i++, t++) f(b + i, t); } };
      rows([&](i64 i, i64 t) { for (int q = 0; q < nk; q++) W[q * m + t] = L.B[i * nk + q]; });
      for (int q = 0; q < nk; q++) {
        double *w = W + q * m; const double n0 = K.dot(m, w, w); for (int pass = 0; pass < 2; pass++) for (int p = 0; p < q; p++) { const double s = K.dot(m, W + p * m, w); K.axpy(m, -s, W + p * m, w); T[p * nk + q] += s; }
        const double n1 = K.dot(m, w, w); if (n1 <= 1e-18 * n0 || !(n1 > 0)) { std::memset(w, 0, (size_t)m * 8); continue; } /* this mode adds nothing here */
        const double s = std::sqrt(n1); T[q * nk + q] = s; for (i64 t = 0; t < m; t++) w[t] /= s;
      }
      rows([&](i64 i, i64 t) { for (int q = 0; q < nk; q++) Q[i * nk + q] = W[q * m + t]; });
    }
  });
}
void mgReach(const Level &L, const int *g, i64 na, int *lp) {
  const int cb = L.nk / L.bs;
  cut(L.nu, ROWS, [&](i64 a, i64 b) { /* how many aggregates every unit reaches */
    Bag &W = bag(); int *seen = W.seen.need(na), *list = W.list.need(1024);
    for (i64 u = a; u < b; u++) {
      const i64 r0 = L.first(u), r1 = r0 + (u < L.n2 ? 2 : 1); int k = 0; if (g[u] >= 0) {
        seen[g[u]] = 0; list[k++] = g[u];
        for (i64 r = r0; r < r1; r++) { const Slab &c = L.A.slab[L.A.of[r >> 5]]; const uint32_t *cols = c.cols + c.sp[(r >> 5) - c.s0] + (r & 31); for (int i = 0; i < L.A.len[r]; i++, cols += 32) { const int h = g[L.unit(*cols)]; if (h >= 0 && seen[h] < 0) { seen[h] = 0; if (k == W.list.n) list = W.list.need(2 * k); list[k++] = h; } } }
        for (int i = 0; i < k; i++) seen[list[i]] = -1;
      }
      for (i64 r = r0; r < r1; r++) lp[r] = k * cb;
    }
  });
}
void mgSmooth(const Level &L, const int *g, i64 na, const double *Q, double w, const Ell &P) {
  const SmoothJob J = {&L, g, Q, w, &P}; const MgKern &K = mgKern(); cut(L.nu, ROWS / 2, [&](i64 a, i64 b) { Bag &W = bag(); W.seen.need(na); W.list.need(1024); K.smooth(J, W, a, b); });
}

/* what the pieces of P'AP work on: local numbers for the rows of P they need and for the aggregates in those, and those rows in 64 bits side by side */
static void localise(const TripleJob &J, Bag &W, i64 r0, i64 r1) {
  const Level &L = *J.L; const Ell &P = *J.P; const int bs = L.bs, nk = L.nk, cb = nk / bs, bb = bs * bs, PS = bs * nk; i64 m = 0; for (i64 r = r0; r < r1; r++) m += L.A.len[r] + 1; int *lc = W.lc.need(m), *js = W.js.need(2048), nj = 0;
  uint32_t mask = 8191; int *find = W.find.need(mask + 1); std::memset(find, 0xff, (size_t)(mask + 1) * 4); auto place = [&](int j) { uint32_t h = ((uint32_t)j * 2654435761u >> 12) & mask; while (find[h] >= 0 && js[find[h]] != j) h = (h + 1) & mask; return h; };
  auto local = [&](int j) { const uint32_t h = place(j); if (find[h] >= 0) return find[h]; if (nj == W.js.n) js = W.js.need(2 * nj); js[nj] = j; find[h] = nj++; if (2 * nj > (int)mask) { mask = 2 * mask + 1; find = W.find.need(mask + 1); std::memset(find, 0xff, (size_t)(mask + 1) * 4); for (int i = 0; i < nj; i++) find[place(js[i])] = i; } return nj - 1; };
  for (i64 r = r0; r < r1; r++) { if (!P.len[r]) continue; const Slab &c = L.A.slab[L.A.of[r >> 5]]; const uint32_t *cols = c.cols + c.sp[(r >> 5) - c.s0] + (r & 31); *lc++ = local((int)r); for (int k = 0; k < L.A.len[r]; k++, cols += 32) *lc++ = local((int)*cols); }
  int *pr = W.pr.need(nj + 1), *seen = W.seen.p; pr[0] = 0; for (int i = 0; i < nj; i++) pr[i + 1] = pr[i] + P.len[js[i]] / cb;
  int *id = W.id.need(pr[nj]), *glob = W.glob.need(1024), ng = 0; double *o = more(W.P, 0, (i64)pr[nj] * PS + 8);
  for (int i = 0, q = 0; i < nj; i++) {
    const i64 j = js[i]; const Slab &c = P.slab[P.of[j >> 5]]; const i64 p0 = c.sp[(j >> 5) - c.s0]; const int l = (int)(j & 31); const uint32_t *cols = c.cols + p0 + l; const float *v = c.f + p0 * bb + l;
    for (; q < pr[i + 1]; q++, cols += 32 * cb, o += PS) {
      const int a = (int)*cols / cb; id[q] = a; if (seen[a] < 0) { seen[a] = 0; if (ng == W.glob.n) glob = W.glob.need(2 * ng); glob[ng++] = a; }
      if (bs == 1) { o[0] = *v; v += 32; } else for (int y = 0; y < cb; y++, v += 288) for (int k = 0; k < 3; k++) for (int h = 0; h < 3; h++) o[k * nk + 3 * y + h] = v[32 * (3 * k + h)];
    }
  }
  std::sort(glob, glob + ng); for (int i = 0; i < ng; i++) seen[glob[i]] = i; for (int q = 0; q < pr[nj]; q++) id[q] = seen[id[q]]; for (int i = 0; i < ng; i++) seen[glob[i]] = -1;
  W.ng = ng; more(W.T, 0, (i64)ng * 20 + 8); const i64 w = (ng + 63) >> 6; more(W.bits, 0, w + 1); std::memset(W.bits.p, 0, (size_t)(w + 1) * 8);
}
/* P'AP. Every piece of fine rows collects its own pairs of aggregates; neighbours in space are neighbours in number, so that is a small table that stays in the
   cache. The pieces are then added up row by row of the coarse matrix, always in the same order. */
void mgTriple(const Level &L, i64 na, const Ell &P, Out &o) {
  struct Piece { char *mem = nullptr; i64 n = 0; uint64_t *key = nullptr; double *v = nullptr; ~Piece() { bigFree(mem); } }; const int nk = L.nk, kk = nk * nk;
  const i64 np = (L.nb + ROWS - 1) / ROWS; std::vector<Piece> piece(np); const TripleJob J = {&L, &P}; const MgKern &K = mgKern();
  each(np, [&](i64 q) {
    Bag &W = bag(); const i64 r1 = std::min(L.nb, (q + 1) * ROWS); W.seen.need(na); localise(J, W, q * ROWS, r1); W.open(); W.cap = 0; K.triple(J, W, q * ROWS, r1); Piece &T = piece[q]; const i64 n = T.n = W.nnz; if (!n) return;
    T.mem = static_cast<char *>(bigAlloc((size_t)n * (8 + 8 * kk) + 64)); if (!T.mem) throw std::bad_alloc(); T.key = reinterpret_cast<uint64_t *>(T.mem); T.v = reinterpret_cast<double *>(T.mem + (n * 8 + 63) / 64 * 64);
    i64 i = 0; auto keep = [&](i64 s) { T.key[i] = (uint64_t)(uint32_t)W.glob.p[W.hi.p[s]] << 32 | (uint32_t)W.glob.p[W.hj.p[s]]; K.plain(nk, W, s, T.v + i * kk); i++; };
    /* in rising order: local numbers rise with the real ones */
    if (W.flat) { for (int a = 0; a < W.ng; a++) for (int b = a; b < W.ng; b++) if (W.tab.p[a * W.ng + b] >= 0) keep(W.tab.p[a * W.ng + b]); }
    else { struct Ref { uint64_t key; i64 s; bool operator<(const Ref &b) const { return key < b.key; } }; std::vector<Ref> r(n); for (i64 s = 0; s < n; s++) r[s] = {(uint64_t)(uint32_t)W.hi.p[s] << 32 | (uint32_t)W.hj.p[s], s}; std::sort(r.begin(), r.end()); for (const Ref &t : r) keep(t.s); }
  });
  /* which stretch of which piece belongs to coarse row a */
  struct Run { int piece, from, to; }; std::vector<int> rat(na + 2, 0); std::vector<std::vector<int>> cuts(np);
  each(np, [&](i64 q) { const Piece &T = piece[q]; for (i64 i = 0; i < T.n; i++) if (!i || T.key[i] >> 32 != T.key[i - 1] >> 32) cuts[q].push_back((int)i); cuts[q].push_back((int)T.n); });
  for (i64 q = 0; q < np; q++) for (size_t i = 0; i + 1 < cuts[q].size(); i++) rat[(piece[q].key[cuts[q][i]] >> 32) + 2]++;
  for (i64 a = 0; a <= na; a++) rat[a + 1] += rat[a];
  std::vector<Run> runs(rat[na + 1]); for (i64 q = 0; q < np; q++) for (size_t i = 0; i + 1 < cuts[q].size(); i++) runs[rat[(piece[q].key[cuts[q][i]] >> 32) + 1]++] = {(int)q, cuts[q][i], cuts[q][i + 1]};
  /* rat[a] .. rat[a+1] now are the runs of row a */
  int *cp = static_cast<int *>(o.take("cp", 0, na + 1)); std::vector<std::vector<int>> cols((na + 63) / 64);
  std::vector<int> cnt(na, 0); cut(na, 64, [&](i64 a0, i64 a1) { std::vector<int> &out = cols[a0 / 64], w; for (i64 a = a0; a < a1; a++) { w.clear(); for (int i = rat[a]; i < rat[a + 1]; i++) { const Run &R = runs[i]; for (int s = R.from; s < R.to; s++) w.push_back((int)(uint32_t)piece[R.piece].key[s]); } std::sort(w.begin(), w.end()); w.erase(std::unique(w.begin(), w.end()), w.end()); cnt[a] = (int)w.size(); out.insert(out.end(), w.begin(), w.end()); } });
  const i64 nnz = scan(na, cp, [&](i64 a) { return cnt[a]; }); int *cj = static_cast<int *>(o.take("cj", 0, nnz)); double *cv = static_cast<double *>(o.take("cv", 4, nnz * kk));
  cut(na, 64, [&](i64 a0, i64 a1) {
    std::memcpy(cj + cp[a0], cols[a0 / 64].data(), cols[a0 / 64].size() * 4); std::memset(cv + (i64)cp[a0] * kk, 0, (size_t)((cp[a1] - cp[a0]) * (i64)kk) * 8);
    for (i64 a = a0; a < a1; a++) for (int i = rat[a]; i < rat[a + 1]; i++) { const Run &R = runs[i]; const Piece &T = piece[R.piece]; int at = cp[a]; for (int s = R.from; s < R.to; s++) { const int b = (int)(uint32_t)T.key[s]; while (cj[at] != b) at++; const double *v = T.v + (i64)s * kk; double *c = cv + (i64)at * kk; for (int k = 0; k < kk; k++) c[k] += v[k]; } }
  });
  /* row lengths of the whole coarse matrix, off-diagonal blocks only */
  const int cb = nk / L.bs; int *len = static_cast<int *>(o.take("len", 0, na * cb)), *lp = static_cast<int *>(o.take("lp", 0, na + 1)); std::vector<int> low(na + 1, 0); for (i64 a = 0; a < na; a++) for (int s = cp[a]; s < cp[a + 1]; s++) if (cj[s] != a) low[cj[s]]++;
  scan(na, lp, [&](i64 a) { return low[a]; }); int *li = static_cast<int *>(o.take("li", 0, lp[na])), *ls = static_cast<int *>(o.take("ls", 0, lp[na])); { std::vector<int> at(lp, lp + na); for (i64 a = 0; a < na; a++) for (int s = cp[a]; s < cp[a + 1]; s++) if (cj[s] != a) { const int k = at[cj[s]]++; li[k] = (int)a; ls[k] = s; } }
  cut(na, 4096, [&](i64 a0, i64 a1) { for (i64 a = a0; a < a1; a++) { bool own = cp[a] < cp[a + 1] && cj[cp[a]] == a; for (int q = 0; q < cb; q++) len[a * cb + q] = (low[a] + cp[a + 1] - cp[a] - (own ? 1 : 0)) * cb + (own ? cb - 1 : 0); } });
  each(np, [&](i64 q) { bigFree(piece[q].mem); piece[q].mem = nullptr; });
}
/* the coarse matrix as a level: A is laid out for the lengths above, everything in it still zero. Rows are sorted by column */
template <int BS, int CB> static void coarse(Level &L) {
  const Pairs &C = L.C; enum { BB = BS * BS, NK = BS * CB, KK = NK * NK };
  cut(L.nu, 32, [&](i64 a0, i64 a1) {
    for (i64 a = a0; a < a1; a++) for (int x = 0; x < CB; x++) {
      const i64 r = a * CB + x; const Slab &c = L.A.slab[L.A.of[r >> 5]]; const i64 p = c.sp[(r >> 5) - c.s0]; const int l = (int)(r & 31); double t[9] = {0}, *D = L.D + r * BB; float *v = c.f + p * BB + l; uint32_t *cols = c.cols + p + l; std::memset(D, 0, sizeof(double) * BB);
      auto put = [&](i64 col, const double *h, int i0, int j0, bool flip) { *cols = (uint32_t)col; cols += 32; for (int i = 0; i < BS; i++) for (int j = 0; j < BS; j++) { const double w = flip ? h[(j0 + j) * NK + i0 + i] : h[(i0 + i) * NK + j0 + j]; v[32 * (BS * i + j)] = (float)w; t[BS * i + j] += w; } v += 32 * BB; };
      for (int k = C.lp[a]; k < C.lp[a + 1]; k++) for (int y = 0; y < CB; y++) put((i64)C.li[k] * CB + y, C.cv + (i64)C.ls[k] * KK, BS * x, BS * y, true);
      for (int s = C.cp[a]; s < C.cp[a + 1]; s++) for (int y = 0; y < CB; y++) { const double *h = C.cv + (i64)s * KK; if (C.cj[s] == a && x == y) { for (int i = 0; i < BS; i++) for (int j = 0; j < BS; j++) D[BS * i + j] = 0.5 * (h[(BS * x + i) * NK + BS * x + j] + h[(BS * x + j) * NK + BS * x + i]); } else put((i64)C.cj[s] * CB + y, h, BS * x, BS * y, false); }
      for (int i = 0; i < BS; i++) { double &d = D[(BS + 1) * i]; L.held[r * BS + i] = 0; if (!(d > 1e-14)) { d = 1; L.held[r * BS + i] = 1; } } /* modes an aggregate doesn't have */
      for (int i = 0; i < BB; i++) L.S[r * BB + i] = (float)(D[i] + t[i]);
    }
  });
}
void mgCoarse(Level &C) { if (C.bs == 1) coarse<1, 1>(C); else if (C.nk == 3) coarse<3, 1>(C); else coarse<3, 2>(C); }

/* the transpose of a transfer, a block row per coarse block. Row and place of every entry are gathered per aggregate first and sorted, since many cores fill the lists at once */
void mgTurn(const Ell &P, i64 na, int cb, Out &o) {
  int *lr = static_cast<int *>(o.take("lr", 0, na * cb)), *at = static_cast<int *>(o.take("at", 0, na + 1)); std::unique_ptr<std::atomic<int>[]> c(new std::atomic<int>[na + 1]); for (i64 a = 0; a <= na; a++) c[a].store(0, std::memory_order_relaxed);
  auto entries = [&](auto &&f) { cut(P.rows, 2048, [&](i64 r0, i64 r1) { for (i64 r = r0; r < r1; r++) { const Slab &s = P.slab[P.of[r >> 5]]; const uint32_t *cols = s.cols + s.sp[(r >> 5) - s.s0] + (r & 31); for (int k = 0; k < P.len[r]; k += cb, cols += 32 * cb) f((i64)*cols / cb, r, k); } }); };
  entries([&](i64 a, i64, int) { c[a].fetch_add(1, std::memory_order_relaxed); });
  const i64 all = scan(na, at, [&](i64 a) { return c[a].load(std::memory_order_relaxed); }); for (i64 a = 0; a < na; a++) { for (int q = 0; q < cb; q++) lr[a * cb + q] = at[a + 1] - at[a]; c[a].store(at[a], std::memory_order_relaxed); }
  uint64_t *w = static_cast<uint64_t *>(o.take("k", 4, all)); entries([&](i64 a, i64 r, int k) { w[c[a].fetch_add(1, std::memory_order_relaxed)] = (uint64_t)r << 32 | (uint32_t)k; });
  cut(na, 16, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) std::sort(w + at[i], w + at[i + 1]); });
}
template <int BS> static void turned(const Ell &P, i64 na, int cb, const int *at, const uint64_t *w, const Ell &R) {
  cut(na, 16, [&](i64 a0, i64 a1) {
    for (i64 a = a0; a < a1; a++) for (int x = 0; x < cb; x++) {
      const i64 q = a * cb + x; const Slab &c = R.slab[R.of[q >> 5]]; const i64 p0 = c.sp[(q >> 5) - c.s0]; const int l = (int)(q & 31); uint32_t *cols = c.cols + p0 + l; float *o = c.f + p0 * BS * BS + l;
      for (int k = at[a]; k < at[a + 1]; k++, cols += 32, o += 32 * BS * BS) { const i64 r = (i64)(w[k] >> 32); const Slab &e = P.slab[P.of[r >> 5]]; const float *v = e.f + ((i64)e.sp[(r >> 5) - e.s0] + 32 * ((i64)(uint32_t)w[k] + x)) * BS * BS + (r & 31); *cols = (uint32_t)r; for (int i = 0; i < BS; i++) for (int j = 0; j < BS; j++) o[32 * (BS * j + i)] = v[32 * (BS * i + j)]; }
    }
  });
}
void mgTranspose(const Ell &P, i64 na, int cb, const int *at, const double *k, const Ell &R) { const uint64_t *w = reinterpret_cast<const uint64_t *>(k); if (P.bs == 1) turned<1>(P, na, cb, at, w, R); else turned<3>(P, na, cb, at, w, R); }

/* ================================================================ the smallest level as a dense inverse
   Gauss-Jordan by blocks on the lower half (the symmetric sweep operator, Goodnight 1979): with C the block column of the pivot and X = C inv(pivot), every
   step does M -= X C', puts X where C was and -inv(pivot) on the diagonal; after all steps M is minus the inverse. Each step is one big product, so the cores
   share it. Pivots are those of a Cholesky factorisation, and a matrix that isn't positive gets a slightly larger diagonal and another try. */
bool mgDense(const Level &L, float *inv) {
  const i64 n = L.nb * L.bs, nn = n * n; const int bs = L.bs, bb = bs * bs; enum { KB_ = 32 }; const Kern &K = kern(); Buf a, m, w, packed; double *A = a.need((size_t)nn), *M = m.need((size_t)nn), *X = w.need((size_t)(2 * n * KB_)), *C = X + n * KB_, *pk = packed.need((size_t)((n + 64) * KB_ + 64 * KB_));
  cut(L.nb, 32, [&](i64 r0, i64 r1) {
    std::memset(A + r0 * bs * n, 0, (size_t)((r1 - r0) * bs * n) * 8);
    for (i64 r = r0; r < r1; r++) { const Slab &c = L.A.slab[L.A.of[r >> 5]]; const int l = (int)(r & 31); for (int i = 0; i < bs; i++) for (int j = 0; j < bs; j++) { double *q = A + (bs * r + i) * n + j; q[bs * r] = L.D[bb * r + bs * i + j]; i64 p = c.sp[(r >> 5) - c.s0]; for (int k = 0; k < L.A.len[r]; k++, p += 32) { const i64 at = p * bb + l + 32 * (bs * i + j); q[bs * (i64)c.cols[p + l]] = L.A.wide ? c.d[at] : c.f[at]; } } }
  });
  if (L.C.cp) { const Pairs &C = L.C; const int nk = L.nk, cb = nk / bs; cut(L.nu, 16, [&](i64 a0, i64 a1) { /* the exact numbers, all but the blocks on the diagonal */
    for (i64 a = a0; a < a1; a++) for (int i = 0; i < nk; i++) {
      double *q = A + (a * nk + i) * n; for (int k = C.lp[a]; k < C.lp[a + 1]; k++) { const double *h = C.cv + (i64)C.ls[k] * nk * nk; for (int j = 0; j < nk; j++) q[(i64)C.li[k] * nk + j] = h[j * nk + i]; }
      for (int s = C.cp[a]; s < C.cp[a + 1]; s++) { const double *h = C.cv + (i64)s * nk * nk; for (int j = 0; j < nk; j++) if (C.cj[s] != a || (i / bs != j / bs && cb > 1)) q[(i64)C.cj[s] * nk + j] = h[i * nk + j]; }
    } }); }
  double one[KB_], minus[KB_]; for (int i = 0; i < KB_; i++) { one[i] = 1; minus[i] = -1; } const i64 NC = NB / (2 * K.W) * (2 * K.W), piece = 24;
  double s = 0;
  for (int t = 0; t < 8; t++, s = s > 0 ? s * 30 : 1e-10) {
    cut(n, 32, [&](i64 i0, i64 i1) { std::memcpy(M + i0 * n, A + i0 * n, (size_t)((i1 - i0) * n) * 8); if (s > 0) for (i64 i = i0; i < i1; i++) M[i * n + i] *= 1 + s; });
    bool good = true;
    for (i64 k0 = 0; k0 < n && good; k0 += KB_) {
      const i64 k1 = std::min(n, k0 + KB_), k = k1 - k0; double G[KB_ * KB_], Y[KB_ * KB_], N[KB_ * KB_], pn[KB_ * (KB_ + 32)];
      /* the pivot block and its inverse, through its Cholesky factor G */
      for (i64 i = 0; i < k && good; i++) for (i64 j = 0; j <= i; j++) { double v = M[(k0 + i) * n + k0 + j]; for (i64 h = 0; h < j; h++) v -= G[i * k + h] * G[j * k + h]; if (j < i) G[i * k + j] = v * G[j * k + j]; else { const double d = A[(k0 + i) * (n + 1)] * (1 + s); if (!(v > 1e-13 * std::fabs(d)) || !(v > 0)) { good = false; break; } G[i * k + i] = 1 / std::sqrt(v); } }
      if (!good) break;
      std::memset(Y, 0, sizeof Y); for (i64 i = 0; i < k; i++) { const double g = G[i * k + i]; double *y = Y + i * k; for (i64 h = 0; h < i; h++) { const double f = G[i * k + h], *q = Y + h * k; for (i64 j = 0; j <= h; j++) y[j] -= f * q[j]; } for (i64 j = 0; j < i; j++) y[j] *= g; y[i] = g; }
      std::memset(N, 0, sizeof N); for (i64 h = 0; h < k; h++) for (i64 i = 0; i <= h; i++) { const double f = Y[h * k + i], *q = Y + h * k; double *o = N + i * k; for (i64 j = 0; j <= i; j++) o[j] += f * q[j]; } for (i64 i = 0; i < k; i++) for (i64 j = 0; j < i; j++) N[j * k + i] = N[i * k + j];
      /* C = M(:, pivot) with zeros at the pivot itself, X = C N, packed for the product */
      for (i64 i = 0; i < k0; i++) for (i64 j = 0; j < k; j++) C[i * k + j] = M[(k0 + j) * n + i]; for (i64 i = k0; i < k1; i++) for (i64 j = 0; j < k; j++) C[i * k + j] = 0; for (i64 i = k1; i < n; i++) std::memcpy(C + i * k, M + i * n + k0, (size_t)k * 8);
      K.packB(N, k, k, k, minus, 0, pn); K.packB(C, k, n, k, one, 0, pk);
      cut(n, piece, [&](i64 i0, i64 i1) {
        std::memset(X + i0 * k, 0, (size_t)((i1 - i0) * k) * 8); K.update(C + i0 * k, k, i1 - i0, pn, k, k, X + i0 * k, k, nullptr, nullptr, -1, 0);
        for (i64 j0 = 0; j0 < i1; j0 += NC) { const i64 a0 = std::max(i0, j0); K.update(X + a0 * k, k, i1 - a0, pk + j0 * k, std::min(NC, n - j0), k, M + a0 * n + j0, n, nullptr, nullptr, a0 - j0, 0); }
        for (i64 i = i0; i < i1; i++) { if (i >= k1) std::memcpy(M + i * n + k0, X + i * k, (size_t)k * 8); else if (i >= k0) for (i64 j = 0; j < k; j++) M[i * n + k0 + j] = -N[(i - k0) * k + j]; }
      });
      for (i64 i = 0; i < k0; i++) for (i64 j = 0; j < k; j++) M[(k0 + j) * n + i] = X[i * k + j];
    }
    if (good) { cut(n, 16, [&](i64 i0, i64 i1) { for (i64 i = i0; i < i1; i++) for (i64 j = 0; j < n; j++) inv[i * n + j] = (float)-(j <= i ? M[i * n + j] : M[j * n + i]); }); return true; }
  }
  return false;
}

/* ================================================================ vectors between the card's rounds */
template <class F> static double added(i64 n, F &&f) { const i64 g = 1 << 14, m = (n + g - 1) / g; std::vector<double> s(m); chunks(n, g, [&](i64 a, i64 b) { double t = 0; for (i64 i = a; i < b; i++) t += f(i); s[a / g] = t; }); double t = 0; for (double v : s) t += v; return t; }
void mgLoad(i64 n, const double *r, const uint32_t *pos, double g, float *f) { chunks(n, 1 << 14, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) f[pos[i]] = (float)(r[i] / g); }); }
double mgTake(i64 n, const float *d, const uint32_t *pos, double s, double *z, const double *q) { return added(n, [&](i64 i) { return (z[i] = s * d[pos[i]]) * q[i]; }); }
double mgAim(i64 n, const double *z, double b, double *p, const double *r) { return added(n, [&](i64 i) { return (p[i] = z[i] + b * p[i]) * r[i]; }); }
double mgMove(i64 n, double a, const double *p, const double *q, double *x, double *r) { return added(n, [&](i64 i) { x[i] += a * p[i]; const double v = r[i] -= a * q[i]; return v * v; }); }
double mgLess(i64 n, const double *b, const double *q, double *r) { return added(n, [&](i64 i) { const double v = r[i] = b[i] - q[i]; return v * v; }); }
}  // namespace cw
