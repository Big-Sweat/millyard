/* Cribwork native engine: fill-reducing order and symbolic analysis of a sparse symmetric matrix, on all cores.
   The method is the one in js/la.js, which stays the reference and the fallback: nested dissection (George 1973) of the graph of nodes, with
   multilevel vertex separators (Hendrickson and Leland 1995; Karypis and Kumar 1998) refined by Fiduccia-Mattheyses moves (1982, for separators
   Ashcraft and Liu 1997), minimum degree on the small leaves, then the elimination tree (Liu 1990), column counts (Gilbert, Ng and Peyton 1994),
   supernodes and their amalgamation. The two halves of a cut no longer touch, so they are worked on side by side. Every random choice is seeded by
   the place of the piece in the order, never by a thread, so the result is the same on any number of threads. */
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <memory>
#include <vector>
#include "js.h"
#include "ldl.h"
namespace cw {
namespace {
const int LEAF = 120, SLICE = 480, ALONE = 1200; /* a piece of at most ALONE vertices stays with one thread to the end */
typedef std::vector<int> VI;
/* integers without a first value: big ones come straight from the operating system */
struct Ints {
  int *p = nullptr; size_t n = 0;
  Ints() {}
  explicit Ints(size_t m) { need(m); }
  Ints(Ints &&o) noexcept : p(o.p), n(o.n) { o.p = nullptr; o.n = 0; }
  Ints &operator=(Ints &&o) noexcept { std::swap(p, o.p); std::swap(n, o.n); return *this; }
  Ints(const Ints &) = delete; Ints &operator=(const Ints &) = delete;
  ~Ints() { bigFree(p); }
  int *need(size_t m) { if (m > n || !p) { bigFree(p); p = static_cast<int *>(bigAlloc(m * 4)); n = p ? m : 0; if (!p) throw std::bad_alloc(); } return p; }
  int &operator[](size_t i) { return p[i]; }
  int operator[](size_t i) const { return p[i]; }
};
struct Graph { int n = 0; Ints x, a, ew, vw; bool weighted = false; };  /* ew only when weighted: how many edges of the full graph an edge stands for */
struct Rand {
  uint32_t s;
  explicit Rand(uint64_t k) { k = (k + 0x9e3779b97f4a7c15ull) * 0xbf58476d1ce4e5b9ull; k ^= k >> 29; k *= 0x94d049bb133111ebull; s = (uint32_t)(k >> 32); if (!s) s = 1; }
  int operator()(int n) { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return (int)(((uint64_t)s * (uint32_t)n) >> 32); }
};
/* max-heap over vertex numbers with changeable keys */
struct Heap {
  VI key, at, h; int n = 0;
  void fit(int m) { if ((int)at.size() < m) { key.resize(m); h.resize(m); at.assign(m, -1); n = 0; } }
  void clear() { for (int i = 0; i < n; i++) at[h[i]] = -1; n = 0; }
  void up(int i) { const int v = h[i], k = key[v]; while (i > 0) { const int p = (i - 1) >> 1, w = h[p]; if (key[w] >= k) break; h[i] = w; at[w] = i; i = p; } h[i] = v; at[v] = i; }
  void down(int i) { const int v = h[i], k = key[v]; for (;;) { int c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && key[h[c + 1]] > key[h[c]]) c++; const int w = h[c]; if (key[w] <= k) break; h[i] = w; at[w] = i; i = c; } h[i] = v; at[v] = i; }
  void set(int v, int k) { const int i = at[v]; if (i < 0) { key[v] = k; h[n] = v; at[v] = n; up(n++); } else { const int o = key[v]; key[v] = k; if (k > o) up(i); else if (k < o) down(i); } }
  void del(int v) { const int i = at[v]; if (i < 0) return; at[v] = -1; const int w = h[--n]; if (w != v) { h[i] = w; at[w] = i; up(i); down(at[w]); } }
  bool has(int v) const { return at[v] >= 0; }
  int top() const { return h[0]; }
};
struct Scratch { Heap H[2]; VI ed[2], log, pull, pullAt; std::vector<unsigned char> lock; void fit(int n) { for (int k = 0; k < 2; k++) { H[k].fit(n); if ((int)ed[k].size() < n) ed[k].resize(n); } if ((int)lock.size() < n) lock.assign(n, 0); } };
typedef std::vector<unsigned char> Where;  /* 0, 1 = sides, 2 = separator */

/* moves separator vertices to a side, pulling their neighbours on the other side in; keeps the best state seen */
double refine(const Graph &g, unsigned char *where, i64 *pw, int passes, Scratch &S, double maxSide, int stall) {
  const int n = g.n, *x = g.x.p, *adj = g.a.p, *vw = g.vw.p;
  S.fit(n);
  Heap *H = S.H; int *ed[2] = {S.ed[0].data(), S.ed[1].data()}; unsigned char *lock = S.lock.data();
  auto calc = [&](int v) { int a = 0, b = 0; for (int p = x[v], e = x[v + 1]; p < e; p++) { const int u = adj[p], w = where[u]; if (w == 0) a += vw[u]; else if (w == 1) b += vw[u]; } ed[0][v] = a; ed[1][v] = b; };
  auto score = [&] { return (double)pw[2] + 0.02 * (double)std::llabs(pw[0] - pw[1]) + 10 * std::max(0.0, (double)std::max(pw[0], pw[1]) - maxSide); };
  VI &log = S.log, &pull = S.pull, &pullAt = S.pullAt, sep;
  for (int v = 0; v < n; v++) if (where[v] == 2) sep.push_back(v);
  for (int pass = 0; pass < passes; pass++) {
    H[0].clear(); H[1].clear(); log.clear(); pull.clear(); pullAt.assign(1, 0);
    for (int v : sep) { calc(v); H[0].set(v, vw[v] - ed[1][v]); H[1].set(v, vw[v] - ed[0][v]); }
    const i64 sep0 = pw[2]; double best = score(); size_t bestN = 0; const double start = best;
    while ((int)(log.size() - bestN) < stall) {
      int s = -1, v = -1, gBest = 0; const int heavy = (double)pw[0] > maxSide ? 0 : (double)pw[1] > maxSide ? 1 : -1;
      for (int t = 0; t < 2; t++) {
        if (t == heavy || !H[t].n) continue;
        const int u = H[t].top();
        if (heavy < 0 && (double)(pw[t] + vw[u]) > maxSide) continue;
        const int k = H[t].key[u];
        if (s < 0 || k > gBest || (k == gBest && pw[t] < pw[1 - t])) { gBest = k; s = t; v = u; }
      }
      if (s < 0) break;
      const int o = 1 - s; Heap &ho = H[o], &hs = H[s];
      H[0].del(v); H[1].del(v); lock[v] = 1; where[v] = (unsigned char)s; pw[2] -= vw[v]; pw[s] += vw[v];
      for (int p = x[v], e = x[v + 1]; p < e; p++) {
        const int u = adj[p], w = where[u];
        if (w == 2) { ed[s][u] += vw[v]; if (ho.has(u)) ho.set(u, vw[u] - ed[s][u]); }
        else if (w == o) {
          where[u] = 2; pw[o] -= vw[u]; pw[2] += vw[u]; pull.push_back(u);
          for (int q = x[u], f = x[u + 1]; q < f; q++) { const int y = adj[q]; if (where[y] == 2 && y != u) { ed[o][y] -= vw[u]; if (hs.has(y)) hs.set(y, vw[y] - ed[o][y]); } }
          calc(u);
          if (!lock[u]) { H[0].set(u, vw[u] - ed[1][u]); H[1].set(u, vw[u] - ed[0][u]); }
        }
      }
      log.push_back(v); pullAt.push_back((int)pull.size());
      const double c = score();
      if (c < best - 1e-9) { best = c; bestN = log.size(); }
    }
    for (int v : log) lock[v] = 0;
    for (size_t q = 0; q < (size_t)pullAt[bestN]; q++) sep.push_back(pull[q]);
    for (size_t k = log.size(); k-- > bestN;) {
      const int v = log[k], s = where[v], o = 1 - s;
      where[v] = 2; pw[s] -= vw[v]; pw[2] += vw[v];
      for (int q = pullAt[k]; q < pullAt[k + 1]; q++) { const int u = pull[q]; where[u] = (unsigned char)o; pw[o] += vw[u]; pw[2] -= vw[u]; }
    }
    /* the list of separator vertices for the next pass, in rising order and each once */
    size_t m = 0; for (int v : sep) if (where[v] == 2) sep[m++] = v;
    sep.resize(m); std::sort(sep.begin(), sep.end()); sep.erase(std::unique(sep.begin(), sep.end()), sep.end());
    if (!(best < start - 1e-9) || sep0 == 0) break;
  }
  H[0].clear(); H[1].clear();
  return score();
}

/* pair vertices along heavy edges and contract. map: fine -> coarse */
void coarsen(const Graph &g, double maxW, Rand &rnd, Graph &c, Ints &map) {
  const int n = g.n, *x = g.x.p, *adj = g.a.p, *vw = g.vw.p, *ew = g.weighted ? g.ew.p : nullptr;
  Ints ord(n), mate(n); map.need(n);
  for (int i = 0; i < n; i++) { ord[i] = i; mate[i] = -1; }
  for (int i = n - 1; i > 0; i--) std::swap(ord[i], ord[rnd(i + 1)]);
  int nc = 0;
  for (int k = 0; k < n; k++) {
    const int v = ord[k]; if (mate[v] >= 0) continue;
    int b = -1, bw = -1;
    for (int p = x[v], e = x[v + 1]; p < e; p++) { const int u = adj[p]; if (mate[u] < 0 && (double)vw[v] + vw[u] <= maxW) { const int w = ew ? ew[p] : 1; if (w > bw) { bw = w; b = u; } } }
    if (b < 0) mate[v] = v; else { mate[v] = b; mate[b] = v; }
    nc++;
  }
  /* pairs are numbered in the order of their first vertex, which keeps neighbours close in memory */
  int k = 0; for (int v = 0; v < n; v++) if (mate[v] >= v) map[v] = map[mate[v]] = k++;
  c.n = nc; c.weighted = true; c.x.need(nc + 1); c.a.need(x[n]); c.ew.need(x[n]); c.vw.need(nc);
  int *cx = c.x.p, *ca = c.a.p, *ce = c.ew.p, q = 0; Ints at(nc); std::fill(at.p, at.p + nc, -1);
  cx[0] = 0; k = 0;
  for (int v = 0; v < n; v++) {
    if (mate[v] < v) continue;
    const int s0 = q; int w = 0;
    for (int t = 0, y = v; t < 2; t++, y = mate[v]) {
      if (t && y == v) break;
      w += vw[y];
      for (int p = x[y], e = x[y + 1]; p < e; p++) { const int u = map[adj[p]]; if (u == k) continue; const int z = ew ? ew[p] : 1, a = at[u]; if (a >= s0) ce[a] += z; else { at[u] = q; ca[q] = u; ce[q++] = z; } }
    }
    c.vw[k] = w; cx[++k] = q;
  }
}

/* vertex separator of a connected graph; the cost, or -1 when there is none */
double separator(const Graph &g0, int tries, uint64_t seed, Where &where) {
  Rand rnd(seed); double tot = 0; for (int i = 0; i < g0.n; i++) tot += g0.vw[i];
  struct Level { Graph g; Ints map; };
  std::vector<std::unique_ptr<Level>> L; const int small = 100; const Graph *g = &g0;
  while (g->n > small) {
    std::unique_ptr<Level> l(new Level); coarsen(*g, 1.5 * tot / small, rnd, l->g, l->map);
    if (l->g.n > 0.95 * g->n) break;
    L.push_back(std::move(l)); g = &L.back()->g;
  }
  Scratch S; const double side = 0.58 * tot; const int n = g->n, *x = g->x.p, *adj = g->a.p, *vw = g->vw.p; S.fit(n);
  double bc = -1; Where w(n), best; VI pullW(n), add;
  for (int t = 0; t < tries; t++) {
    std::fill(w.begin(), w.end(), (unsigned char)1); i64 pw[3] = {0, (i64)tot, 0}; Heap &H = S.H[0]; H.clear();
    for (int v = 0; v < n; v++) { int s = 0; for (int p = x[v]; p < x[v + 1]; p++) s += vw[adj[p]]; pullW[v] = s; }  /* weight a vertex would drag in */
    auto take = [&](int v) { w[v] = 2; pw[1] -= vw[v]; pw[2] += vw[v]; for (int p = x[v]; p < x[v + 1]; p++) { const int y = adj[p]; pullW[y] -= vw[v]; if (H.has(y)) H.set(y, vw[y] - pullW[y]); } };
    const int first = rnd(n); take(first); H.set(first, 0);
    /* grow side 0, always taking the separator vertex that drags the least weight in */
    while (pw[0] < pw[1]) {
      if (!H.n) { int s = -1; for (int i = 0; i < n; i++) if (w[i] == 1) { s = i; break; } if (s < 0) break; take(s); H.set(s, 0); }
      const int v = H.top(); H.del(v); w[v] = 0; pw[2] -= vw[v]; pw[0] += vw[v]; add.clear();
      for (int p = x[v]; p < x[v + 1]; p++) if (w[adj[p]] == 1) { take(adj[p]); add.push_back(adj[p]); }
      for (int u : add) H.set(u, vw[u] - pullW[u]);
    }
    H.clear();
    const double c = refine(*g, w.data(), pw, 6, S, side, 60);
    if ((bc < 0 || c < bc) && pw[0] > 0 && pw[1] > 0) { bc = c; best = w; }
  }
  if (bc < 0) return -1;
  for (size_t l = L.size(); l-- > 0;) {
    const Graph &f = l ? L[l - 1]->g : g0; const int *map = L[l]->map.p; Where z(f.n); i64 pw[3] = {0, 0, 0};
    for (int i = 0; i < f.n; i++) { z[i] = best[map[i]]; pw[z[i]] += f.vw[i]; }
    L[l].reset();
    bc = refine(f, z.data(), pw, 5, S, side, std::min(400, 40 + (f.n >> 4)));
    best.swap(z);
  }
  where.swap(best); return bc;
}

inline int low64(uint64_t x) {
#if defined(__GNUC__) || defined(__clang__)
  return __builtin_ctzll(x);
#else
  unsigned long i; if ((uint32_t)x) { _BitScanForward(&i, (uint32_t)x); return (int)i; } _BitScanForward(&i, (uint32_t)(x >> 32)); return (int)i + 32;
#endif
}
/* exact weighted minimum degree on a small vertex set; vertices around it that are ordered later count towards the degree */
void leafOrder(const int *vs, int nl, const Graph &g, int *out) {
  if (nl < 3) { for (int i = 0; i < nl; i++) out[i] = vs[i]; return; }
  const int cap = 1500, *x = g.x.p, *adj = g.a.p;
  int bits = 10; while ((1 << bits) < 2 * (nl + cap)) bits++;
  const uint32_t mask = (1u << bits) - 1; thread_local VI key, val; key.assign(mask + 1, -1); if (val.size() < key.size()) val.resize(key.size());
  auto slot = [&](int v) { uint32_t h = ((uint32_t)v * 2654435761u) >> (32 - bits); while (key[h] >= 0 && key[h] != v) h = (h + 1) & mask; return h; };
  for (int i = 0; i < nl; i++) { const uint32_t h = slot(vs[i]); key[h] = vs[i]; val[h] = i; }
  VI halo; for (int i = 0; i < nl; i++) for (int p = x[vs[i]], e = x[vs[i] + 1]; p < e && (int)halo.size() < cap; p++) { const int u = adj[p]; const uint32_t h = slot(u); if (key[h] < 0) { key[h] = u; val[h] = nl + (int)halo.size(); halo.push_back(u); } }
  const int N = nl + (int)halo.size(), W = (N + 63) >> 6; std::vector<uint64_t> B((size_t)nl * W, 0); VI w(N); std::vector<i64> deg(nl); std::vector<unsigned char> done(nl, 0);
  bool uniform = true; for (int i = 0; i < N; i++) { w[i] = g.vw[i < nl ? vs[i] : halo[i - nl]]; if (w[i] != w[0]) uniform = false; }
  for (int i = 0; i < nl; i++) { uint64_t *r = &B[(size_t)i * W]; for (int p = x[vs[i]], e = x[vs[i] + 1]; p < e; p++) { const uint32_t h = slot(adj[p]); if (key[h] >= 0) { const int u = val[h]; r[u >> 6] |= (uint64_t)1 << (u & 63); } } r[i >> 6] |= (uint64_t)1 << (i & 63); }
  auto weigh = [&](int i) -> i64 {
    const uint64_t *r = &B[(size_t)i * W];
    if (uniform) {
      uint64_t s = 0;
      for (int k = 0; k < W; k++) { uint64_t y = r[k]; y -= (y >> 1) & 0x5555555555555555ull; y = (y & 0x3333333333333333ull) + ((y >> 2) & 0x3333333333333333ull); y = (y + (y >> 4)) & 0x0f0f0f0f0f0f0f0full; y += y >> 8; y += y >> 16; y += y >> 32; s += y & 127; }
      return (i64)s * w[0];
    }
    i64 s = 0; for (int k = 0; k < W; k++) for (uint64_t y = r[k]; y; y &= y - 1) s += w[(k << 6) + low64(y)];
    return s;
  };
  for (int i = 0; i < nl; i++) deg[i] = weigh(i);
  int last = -1;
  for (int k = 0; k < nl; k++) {
    int m = -1; i64 md = INT64_MAX; const uint64_t *lr = last >= 0 ? &B[(size_t)last * W] : nullptr; auto near = [&](int i) { return (lr[i >> 6] >> (i & 63)) & 1; };
    for (int i = 0; i < nl; i++) if (!done[i] && (deg[i] < md || (deg[i] == md && lr && m >= 0 && near(i) && !near(m)))) { md = deg[i]; m = i; }
    done[m] = 1; out[k] = vs[m]; last = m;
    uint64_t *r = &B[(size_t)m * W]; const int mw = m >> 6; const uint64_t mb = ~((uint64_t)1 << (m & 63)); r[mw] &= mb;
    for (int c = 0, e = (nl + 63) >> 6; c < e; c++) for (uint64_t y = r[c]; y; y &= y - 1) { const int i = (c << 6) + low64(y); if (i >= nl) break; if (done[i]) continue; uint64_t *q = &B[(size_t)i * W]; for (int t = 0; t < W; t++) q[t] |= r[t]; q[mw] &= mb; deg[i] = weigh(i); }
  }
}

/* a set of vertices with its own graph, to be placed at out[pos ...]. id: numbers in the full graph */
struct Piece { int pos = 0, depth = 0; Ints id; Graph g; };
typedef std::unique_ptr<Piece> PieceP;
/* the part of p listed in vs (numbers inside p), in that order. to: scratch of size p.n, holding -1 everywhere before and after */
PieceP cutOut(const Piece &p, const int *vs, int n, int pos, int depth, int *to) {
  PieceP c(new Piece); c->pos = pos; c->depth = depth; c->id.need(n); c->g.n = n; c->g.vw.need(n);
  const int *x = p.g.x.p, *a = p.g.a.p; size_t m = 0;
  for (int i = 0; i < n; i++) { const int v = vs[i]; to[v] = i; c->id[i] = p.id[v]; c->g.vw[i] = p.g.vw[v]; m += x[v + 1] - x[v]; }
  if (n > LEAF) { /* a leaf looks at the full graph instead */
    c->g.x.need(n + 1); c->g.a.need(m); int q = 0; c->g.x[0] = 0;
    for (int i = 0; i < n; i++) { const int v = vs[i]; for (int s = x[v], e = x[v + 1]; s < e; s++) { const int u = to[a[s]]; if (u >= 0) c->g.a[q++] = u; } c->g.x[i + 1] = q; }
  }
  for (int i = 0; i < n; i++) to[vs[i]] = -1;
  return c;
}
/* orders a piece or cuts it in two; the parts that remain are added to kids */
void split(const Piece &P, const Graph &full, int *out, std::vector<PieceP> &kids) {
  const int n = P.g.n, pos = P.pos, depth = P.depth;
  if (!n) return;
  if (n <= LEAF) { leafOrder(P.id.p, n, full, out + pos); return; }
  const int *x = P.g.x.p, *a = P.g.a.p; VI comp(n, -1), que(n), to(n, -1); int nc = 0, t = 0;
  for (int s = 0; s < n; s++) { if (comp[s] >= 0) continue; int h = t; comp[s] = nc; que[t++] = s; while (h < t) { const int v = que[h++]; for (int p = x[v]; p < x[v + 1]; p++) if (comp[a[p]] < 0) { comp[a[p]] = nc; que[t++] = a[p]; } } nc++; }
  if (nc > 1) { /* separate pieces are ordered on their own, small ones packed together into leaves */
    for (int k = 0, at = pos; k < n;) {
      int e = k; do { const int c = comp[que[e]]; int f = e; while (f < n && comp[que[f]] == c) f++; if (e > k && f - k > LEAF) break; e = f; } while (e < n && e - k < LEAF);
      if (k == 0 && e == n) break;
      kids.push_back(cutOut(P, &que[k], e - k, at, depth, to.data())); at += e - k; k = e;
    }
    if (!kids.empty()) return;
  }
  Where W; double cost = -1;
  if (nc == 1) {
    const int nt = depth < 2 ? 5 : depth < 5 ? 3 : 1; Where w[5]; double c[5]; /* more tries than the JavaScript makes: they run side by side */
    std::atomic<bool> short_{false};
    auto one = [&](i64 q) { try { c[q] = separator(P.g, 5, ((uint64_t)pos << 32) ^ ((uint64_t)n << 8) ^ (uint64_t)(depth * 8 + q), w[q]); } catch (const std::bad_alloc &) { short_ = true; } };
    if (n > ALONE) par(nt, one); else for (int q = 0; q < nt; q++) one(q);
    if (short_) throw std::bad_alloc();
    for (int q = 0; q < nt; q++) if (c[q] >= 0 && (cost < 0 || c[q] < cost)) { cost = c[q]; W.swap(w[q]); }
  }
  int c0 = 0, c1 = 0; if (cost >= 0) for (int i = 0; i < n; i++) { if (W[i] == 0) c0++; else if (W[i] == 1) c1++; }
  if (cost < 0 || !c0 || !c1 || n - c0 - c1 > 0.6 * n) { /* no useful separator (nearly dense graph): minimum degree when it is affordable, else as is */
    if (n <= 4000) leafOrder(P.id.p, n, full, out + pos); else std::copy(P.id.p, P.id.p + n, out + pos);
    return;
  }
  /* breadth-first order keeps neighbours in a separator close to each other */
  VI A(c0), B(c1); int i0 = 0, i1 = 0, i2 = pos + c0 + c1;
  for (int k = 0; k < n; k++) { const int i = que[k]; if (W[i] == 0) A[i0++] = i; else if (W[i] == 1) B[i1++] = i; else out[i2++] = P.id[i]; }
  kids.push_back(cutOut(P, A.data(), c0, pos, depth + 1, to.data())); kids.push_back(cutOut(P, B.data(), c1, pos + c0, depth + 1, to.data()));
}
void finishAlone(PieceP p, const Graph &full, int *out) { std::vector<PieceP> st; st.push_back(std::move(p)); while (!st.empty()) { PieceP q = std::move(st.back()); st.pop_back(); split(*q, full, out, st); } }

/* fill-reducing order of a weighted graph: out[new] = old */
void dissect(const Graph &g, int *out) {
  const int nv = g.n; const double lim = std::max(200.0, 12 * std::sqrt((double)nv)); VI hub, rest; rest.reserve(nv);
  /* vertices tied to a large share of the model (remote points, rigid bodies) go last */
  for (int i = 0; i < nv; i++) (g.x[i + 1] - g.x[i] > lim ? hub : rest).push_back(i);
  std::stable_sort(hub.begin(), hub.end(), [&](int a, int b) { return g.x[a + 1] - g.x[a] < g.x[b + 1] - g.x[b]; });
  std::copy(hub.begin(), hub.end(), out + rest.size());
  std::vector<PieceP> now, next; std::atomic<bool> short_{false}; /* no memory: an exception must not leave a pool thread */
  { Piece all; all.id.need(nv); all.g.n = nv; all.g.x.p = g.x.p; all.g.a.p = g.a.p; all.g.vw.p = g.vw.p; for (int i = 0; i < nv; i++) all.id[i] = i;
    VI to(nv, -1); now.push_back(cutOut(all, rest.data(), (int)rest.size(), 0, 0, to.data())); all.g.x.p = all.g.a.p = all.g.vw.p = nullptr; }
  while (!now.empty()) { /* one generation of pieces at a time */
    std::vector<std::vector<PieceP>> kids(now.size());
    par((i64)now.size(), [&](i64 i) { try { PieceP p = std::move(now[i]); if (p->g.n <= ALONE) finishAlone(std::move(p), g, out); else split(*p, g, out, kids[i]); } catch (const std::bad_alloc &) { short_ = true; } });
    if (short_) throw std::bad_alloc();
    next.clear(); for (auto &k : kids) for (auto &p : k) if (p) next.push_back(std::move(p));
    std::stable_sort(next.begin(), next.end(), [](const PieceP &a, const PieceP &b) { return a->g.n > b->g.n; }); /* large ones first, so none is left over at the end */
    now.swap(next);
  }
}

double tri(double w, double h) { return w * h - (w * (w - 1)) / 2; }
double msNow() { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

/* runs of consecutive equations with identical rows and columns */
void groups(int n, const int *ptr, const int *idx, VI &gs) {
  std::unique_ptr<std::atomic<unsigned char>[]> brk(new std::atomic<unsigned char>[n + 1]); auto mark = [&](int i) { brk[i].store(1, std::memory_order_relaxed); };
  chunks(n + 1, 8192, [&](i64 a, i64 b) { for (i64 j = a; j < b; j++) brk[j].store(0, std::memory_order_relaxed); });
  mark(0); mark(n);
  std::vector<unsigned char> same(n + 1, 0);
  chunks(n, 2048, [&](i64 a, i64 b) { for (i64 j = a; j < b && j + 1 < n; j++) { const int s = ptr[j] + 1, e = ptr[j + 1], len = e - s; if (len != ptr[j + 2] - e || (len > 0 && idx[s] != j + 1) || std::memcmp(idx + s, idx + e, (size_t)std::max(0, len) * 4) || len == 0) mark((int)j + 1); else same[j + 1] = 1; } });
  /* a run of rows that ends inside a group cuts it; equal columns have equal runs, so the first one speaks for all */
  chunks(n, 2048, [&](i64 a, i64 b) { for (i64 j = a; j < b; j++) { if (same[j]) continue; int prev = (int)j - 1; for (int p = ptr[j], e = ptr[j + 1]; p < e; p++) { const int i = idx[p]; if (i != prev + 1) { if (p > ptr[j]) mark(prev + 1); mark(i); } prev = i; } if (prev + 1 < n && prev >= 0) mark(prev + 1); } });
  gs.clear(); for (int j = 0; j <= n; j++) if (brk[j].load(std::memory_order_relaxed)) gs.push_back(j);
}

/* the graph of nodes: gs = first equation of each vertex. Its lower part in the old numbering goes to room(0, ng + 1) and room(1, edges), both directions to g */
template <class R> void vertexGraph(int n, const int *ptr, const int *idx, VI &gsv, Graph &g, R &&room) {
  groups(n, ptr, idx, gsv); const int ng = (int)gsv.size() - 1; const int *gs = gsv.data();
  g.n = ng; g.vw.need(ng); g.x.need(ng + 1); int *vw = g.vw.p, *x = g.x.p; Ints grp(n);
  chunks(ng, 4096, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { vw[i] = gs[i + 1] - gs[i]; for (int j = gs[i]; j < gs[i + 1]; j++) grp[j] = (int)i; } });
  int *lp = room(0, (size_t)ng + 1);
  chunks(ng, 1024, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { const int j = gs[i]; int c = 0; for (int p = ptr[j] + vw[i], e = ptr[j + 1]; p < e; p += vw[grp[idx[p]]]) c++; lp[i + 1] = c; } });
  lp[0] = 0; for (int i = 0; i < ng; i++) lp[i + 1] += lp[i];
  const int m = lp[ng]; int *li = room(1, (size_t)m);
  chunks(ng, 1024, [&](i64 a, i64 b) { for (i64 i = a; i < b; i++) { const int j = gs[i]; int q = lp[i]; for (int p = ptr[j] + vw[i], e = ptr[j + 1]; p < e;) { const int h = grp[idx[p]]; li[q++] = h; p += vw[h]; } } });
  std::fill(x, x + ng + 1, 0); for (int i = 0; i < ng; i++) { x[i + 1] += lp[i + 1] - lp[i]; for (int p = lp[i]; p < lp[i + 1]; p++) x[li[p] + 1]++; }
  for (int i = 0; i < ng; i++) x[i + 1] += x[i];
  g.a.need(2 * (size_t)m); int *adj = g.a.p; { Ints nx(ng); std::copy(x, x + ng, nx.p); for (int i = 0; i < ng; i++) for (int p = lp[i]; p < lp[i + 1]; p++) { adj[nx[i]++] = li[p]; adj[nx[li[p]]++] = i; } }
}
/* elimination tree and weighted column counts of a graph taken in the order ord, which is renumbered so that children come first. inv = its inverse */
void tree(const Graph &g, int *ord, int *inv, VI &par_, std::vector<i64> &cc) {
  const int ng = g.n, *x = g.x.p, *adj = g.a.p, *vw = g.vw.p;
  par_.assign(ng, -1); VI anc(ng, -1); int *par = par_.data();
  for (int i = 0; i < ng; i++) inv[ord[i]] = i;
  for (int i = 0; i < ng; i++) for (int u = ord[i], p = x[u], e = x[u + 1]; p < e; p++) { int k = inv[adj[p]]; while (k < i && k != -1) { const int y = anc[k]; anc[k] = i; if (y == -1) { par[k] = i; break; } if (y == i) break; k = y; } }
  { VI head(ng, -1), nxt(ng, -1), post(ng), rank(ng), st(ng), o(ng), q(ng); for (int i = ng - 1; i >= 0; i--) if (par[i] >= 0) { nxt[i] = head[par[i]]; head[par[i]] = i; }
    for (int r = 0, k = 0; r < ng; r++) { if (par[r] >= 0) continue; int t = 0; st[0] = r; while (t >= 0) { const int u = st[t], c = head[u]; if (c < 0) { post[k++] = u; t--; } else { head[u] = nxt[c]; st[++t] = c; } } }
    for (int i = 0; i < ng; i++) rank[post[i]] = i;
    for (int i = 0; i < ng; i++) { o[i] = ord[post[i]]; const int p = par[post[i]]; q[i] = p < 0 ? -1 : rank[p]; }
    std::copy(o.begin(), o.end(), ord); par_.swap(q); par = par_.data(); for (int i = 0; i < ng; i++) inv[ord[i]] = i; }

  /* weighted column counts from the leaves of each row subtree */
  cc.assign(ng, 0);
  { VI first(ng, -1), maxf(ng, -1), prev(ng, -1), up(ng);
    for (int i = 0; i < ng; i++) { up[i] = i; for (int k = i; k != -1 && first[k] == -1; k = par[k]) first[k] = i; }
    for (int j = 0; j < ng; j++) if (first[j] == j) cc[j] = vw[ord[j]];
    for (int j = 0; j < ng; j++) {
      const int u = ord[j]; if (par[j] >= 0) cc[par[j]] -= vw[u];
      for (int p = x[u], e = x[u + 1]; p < e; p++) { const int y = adj[p], i = inv[y]; if (i <= j || first[j] <= maxf[i]) continue; maxf[i] = first[j]; cc[j] += vw[y]; int q = prev[i]; if (q >= 0) { int r = q; while (r != up[r]) r = up[r]; while (q != r) { const int s = up[q]; up[q] = r; q = s; } cc[r] -= vw[y]; } prev[i] = j; }
      if (par[j] >= 0) up[j] = par[j];
    }
    for (int j = 0; j < ng; j++) if (par[j] >= 0) cc[par[j]] += cc[j]; }
}

/* guess(n, ptr, idx) -> { nnz, flops, ng, nc }: the factor of a coarse picture of the matrix, in which a vertex stands for about eight. js/la.js scales it to the full one */
napi_value guess(napi_env env, napi_value *v, size_t argc) {
  if (argc < 3) throw std::string("guess needs a pattern");
  const int n = (int)js::num(env, v[0]); const int *ptr = js::ints(env, v[1], (size_t)n + 1), *idx = js::ints(env, v[2], ptr[n]); const int cap = 8;
  Graph g, c; VI gs; Ints lower[2]; vertexGraph(n, ptr, idx, gs, g, [&](int k, size_t m) { return lower[k].need(m); });
  const int ng = g.n, *x = g.x.p, *adj = g.a.p, *vw = g.vw.p; VI grp(ng, -1), w, size; int nc = 0;
  for (int u = 0; u < ng; u++) {
    if (grp[u] >= 0) continue;
    int k = 1, b = -1; grp[u] = nc; w.push_back(vw[u]);
    for (int p = x[u], e = x[u + 1]; p < e && k < cap; p++) { const int y = adj[p]; if (grp[y] < 0) { grp[y] = nc; w[nc] += vw[y]; k++; } }
    if (2 * k < cap) { /* too small to stand alone: joins the smallest group next door */
      for (int p = x[u], e = x[u + 1]; p < e; p++) { const int h = grp[adj[p]]; if (h >= 0 && h != nc && (b < 0 || size[h] < size[b])) b = h; }
      if (b >= 0 && size[b] < 2 * cap) { for (int p = x[u], e = x[u + 1]; p < e; p++) if (grp[adj[p]] == nc) grp[adj[p]] = b; grp[u] = b; w[b] += w[nc]; size[b] += k; w.pop_back(); continue; }
    }
    size.push_back(k); nc++;
  }
  VI head(nc, -1), next(ng), at(nc, -1); for (int u = ng - 1; u >= 0; u--) { next[u] = head[grp[u]]; head[grp[u]] = u; }
  c.n = nc; c.x.need(nc + 1); c.vw.need(nc); c.a.need(x[ng]); int q = 0; c.x[0] = 0;
  for (int k = 0; k < nc; k++) { for (int u = head[k]; u >= 0; u = next[u]) for (int p = x[u], e = x[u + 1]; p < e; p++) { const int h = grp[adj[p]]; if (h != k && at[h] != k) { at[h] = k; c.a[q++] = h; } } c.x[k + 1] = q; c.vw[k] = w[k]; }
  Ints ord(nc), inv(nc); VI par; std::vector<i64> cc; dissect(c, ord.p); tree(c, ord.p, inv.p, par, cc);
  double nnz = 0, flops = 0; for (int i = 0; i < nc; i++) { const double W = c.vw[ord[i]], h = (double)cc[i]; nnz += tri(W, h); flops += (W * (W + 1) * (2 * W + 1)) / 6 + (h - W) * W * h; }
  napi_value O; napi_create_object(env, &O); js::set(env, O, "nnz", nnz); js::set(env, O, "flops", flops); js::set(env, O, "ng", ng); js::set(env, O, "nc", nc); return O;
}

/* order(n, ptr, idx) -> the object js/la.js calls the symbolic analysis */
napi_value order(napi_env env, napi_value *v, size_t argc) {
  if (argc < 3) throw std::string("order needs a pattern");
  const int n = (int)js::num(env, v[0]); const int *ptr = js::ints(env, v[1], (size_t)n + 1), *idx = js::ints(env, v[2], ptr[n]); const double t0 = msNow();
  napi_value O; napi_create_object(env, &O);
  VI gsv; Graph g; int *lp = nullptr, *li = nullptr; vertexGraph(n, ptr, idx, gsv, g, [&](int k, size_t m) { int *p = js::make<int>(env, O, k ? "li" : "lp", m); (k ? li : lp) = p; return p; });
  const int ng = g.n, *gs = gsv.data(), *vw = g.vw.p, m = lp[ng];
  { int *o = js::make<int>(env, O, "gs", (size_t)ng + 1); std::copy(gs, gs + ng + 1, o); double *w = js::make<double>(env, O, "vw", ng); for (int i = 0; i < ng; i++) w[i] = vw[i]; }
  const double t1 = msNow();
  Ints ordv(ng); int *ord = ordv.p; dissect(g, ord);
  const double t2 = msNow();

  int *inv = js::make<int>(env, O, "inv", ng); VI par_; std::vector<i64> cc; tree(g, ord, inv, par_, cc); const int *par = par_.data();

  /* supernodes of the exact factor */
  VI sOf(ng), s0(1, 0); for (int j = 1; j < ng; j++) { if (!(par[j - 1] == j && cc[j - 1] == cc[j] + vw[ord[j - 1]])) s0.push_back(j); sOf[j] = (int)s0.size() - 1; }
  const int ns0 = ng ? (int)s0.size() : 0; if (!ng) s0.clear(); s0.push_back(ng);
  /* merge a supernode into its parent when that adds few zeros: bigger dense blocks run faster. cols: a chain of exact supernodes per merged one */
  std::vector<double> w(ns0, 0), h(ns0), nz(ns0); VI sp(ns0), cFirst(ns0), cLast(ns0), cNext(ns0, -1); std::vector<char> alive(ns0, 1); std::vector<VI> kids(ns0);
  for (int s = 0; s < ns0; s++) { for (int j = s0[s]; j < s0[s + 1]; j++) w[s] += vw[ord[j]]; h[s] = (double)cc[s0[s]]; nz[s] = tri(w[s], h[s]); const int p = par[s0[s + 1] - 1]; sp[s] = p < 0 ? -1 : sOf[p]; if (sp[s] >= 0) kids[sp[s]].push_back(s); cFirst[s] = cLast[s] = s; }
  for (int s = 0; s < ns0; s++) {
    VI &ks = kids[s];
    for (bool again = true; again && !ks.empty();) {
      again = false; int b = -1; double bz = 1e300, bw = 0;
      for (size_t q = 0; q < ks.size(); q++) {
        const int c = ks[q]; const double Wd = w[c] + w[s], T = tri(Wd, Wd + h[s] - w[s]), z = T - nz[c] - nz[s], f = z / T;
        if ((z <= 0 || Wd <= 12 || (Wd <= 32 && f < 0.35) || (Wd <= 96 && f < 0.12) || f < 0.03) && f < bz) { bz = f; b = (int)q; bw = Wd; }
      }
      if (b >= 0) { const int c = ks[b]; const double Hh = bw + h[s] - w[s]; nz[s] += nz[c]; w[s] = bw; h[s] = Hh; alive[c] = 0; cNext[cLast[c]] = cFirst[s]; cFirst[s] = cFirst[c]; ks.erase(ks.begin() + b); VI kc; kc.swap(kids[c]); for (int k : kc) { ks.push_back(k); sp[k] = s; } again = true; }
    }
  }
  /* final numbering: children first */
  VI snum; { std::vector<std::pair<int, int>> st; for (int s = ns0 - 1; s >= 0; s--) if (alive[s] && sp[s] < 0) st.push_back({s, 0}); while (!st.empty()) { auto &t = st.back(); const VI &ks = kids[t.first]; if (t.second < (int)ks.size()) { const int c = ks[t.second++]; st.push_back({c, 0}); } else { snum.push_back(t.first); st.pop_back(); } } }
  /* very wide supernodes are cut into slices: no storage for the unused upper triangle, and regular progress reports */
  VI gf(1, 0), fcv(1, 0), seq(ng); { int k = 0, eq = 0; for (int s : snum) { const double cut = w[s] > 1.3 * SLICE ? w[s] / std::floor(w[s] / SLICE + 0.5) : 1e300; double c = 0; for (int t = cFirst[s];; t = cNext[t]) { for (int j = s0[t]; j < s0[t + 1]; j++) { if (c >= cut) { gf.push_back(k); fcv.push_back(eq); c -= cut; } seq[k++] = ord[j]; c += vw[ord[j]]; eq += vw[ord[j]]; } if (t == cLast[s]) break; } gf.push_back(k); fcv.push_back(eq); } }
  const int nS = (int)gf.size() - 1; std::copy(seq.begin(), seq.end(), ord); for (int i = 0; i < ng; i++) inv[ord[i]] = i;
  int *eqAt = js::make<int>(env, O, "eqAt", ng + 1), *snOf = js::make<int>(env, O, "snOf", ng), *fc = js::make<int>(env, O, "fc", nS + 1); std::copy(fcv.begin(), fcv.end(), fc);
  eqAt[0] = 0; for (int i = 0; i < ng; i++) eqAt[i + 1] = eqAt[i] + vw[ord[i]];
  for (int s = 0; s < nS; s++) for (int i = gf[s]; i < gf[s + 1]; i++) snOf[i] = s;

  /* rows below each supernode, by vertices, and the place of every vertex block of A inside the panels */
  int *rp = js::make<int>(env, O, "rp", nS + 1), *spar = js::make<int>(env, O, "spar", nS), *bpos = js::make<int>(env, O, "bpos", m); double *px = js::make<double>(env, O, "px", nS + 1);
  Ints cp(ng + 1), ce(m), other(m); { std::fill(cp.p, cp.p + ng + 1, 0); /* entries of the lower vertex graph by their column in the new order; other = their row */
    for (int i = 0; i < ng; i++) for (int p = lp[i]; p < lp[i + 1]; p++) cp[std::min(inv[i], inv[li[p]]) + 1]++;
    for (int i = 0; i < ng; i++) cp[i + 1] += cp[i];
    Ints q(ng); std::copy(cp.p, cp.p + ng, q.p); for (int i = 0; i < ng; i++) for (int p = lp[i]; p < lp[i + 1]; p++) { const int a = inv[i], b = inv[li[p]], k = q[std::min(a, b)]++; ce[k] = p; other[k] = std::max(a, b); } }
  std::vector<VI> below(nS); VI mark(ng, -1), relRow(ng), kHead(nS, -1), kNext(nS, -1), kTail(nS, -1); double nnz = 0, flops = 0, rowSum = 0; int maxW = 0, maxB = 0; rp[0] = 0; px[0] = 0;
  for (int s = 0; s < nS; s++) {
    const int end = gf[s + 1]; VI &list = below[s];
    for (int k = cp[gf[s]]; k < cp[end]; k++) { const int r = other[k]; if (r >= end && mark[r] != s) { mark[r] = s; list.push_back(r); } }
    for (int c = kHead[s]; c >= 0; c = kNext[c]) for (int r : below[c]) if (r >= end && mark[r] != s) { mark[r] = s; list.push_back(r); }
    std::sort(list.begin(), list.end());
    spar[s] = -1; if (!list.empty()) { const int p = spar[s] = snOf[list[0]]; if (kHead[p] < 0) kHead[p] = s; else kNext[kTail[p]] = s; kTail[p] = s; }
    const int Wn = fc[s + 1] - fc[s]; int nr = Wn;
    for (int i = gf[s]; i < end; i++) relRow[i] = eqAt[i] - fc[s];
    for (int r : list) { relRow[r] = nr; nr += vw[ord[r]]; }
    for (int k = cp[gf[s]]; k < cp[end]; k++) bpos[ce[k]] = relRow[other[k]];
    rowSum += nr - Wn; if (rowSum > 2147483647.0) throw std::string("too many rows"); rp[s + 1] = rp[s] + nr - Wn;
    const double wd = Wn, nd = nr; px[s + 1] = px[s] + wd * nd + (double)(((i64)Wn * nr) & 1);
    nnz += tri(wd, nd); flops += (wd * (wd + 1) * (2 * wd + 1)) / 6 + (nd - wd) * wd * nd; maxW = std::max(maxW, Wn); maxB = std::max(maxB, nr - Wn);
  }
  int *rows = js::make<int>(env, O, "rows", rp[nS]), *perm = js::make<int>(env, O, "perm", n);
  chunks(nS, 64, [&](i64 a, i64 b) { for (i64 s = a; s < b; s++) { int q = rp[s]; for (int r : below[s]) for (int e = eqAt[r]; e < eqAt[r + 1]; e++) rows[q++] = e; } });
  for (int i = 0; i < ng; i++) for (int e = 0, o = gs[ord[i]]; e < vw[ord[i]]; e++) perm[eqAt[i] + e] = o + e;
  const double t3 = msNow(); napi_value T; napi_create_object(env, &T); js::set(env, T, "graph", t1 - t0); js::set(env, T, "order", t2 - t1); js::set(env, T, "rest", t3 - t2); js::set(env, T, "total", t3 - t0); napi_set_named_property(env, O, "time", T);
  js::set(env, O, "n", n); js::set(env, O, "ng", ng); js::set(env, O, "ns", nS); js::set(env, O, "size", px[nS]); js::set(env, O, "nnz", nnz); js::set(env, O, "flops", flops); js::set(env, O, "maxW", maxW); js::set(env, O, "maxB", maxB);
  return O;
}
/* layout(n, blocks) -> { ptr, idx } like la.pattern: which entries a matrix has when every element of every block joins all its equations. null = too many */
napi_value layout(napi_env env, napi_value *v, size_t argc) {
  if (argc < 2) throw std::string("layout needs the blocks");
  struct Block { i64 ne; int m; const int *eq; i64 off; }; const int n = (int)js::num(env, v[0]); uint32_t nb = 0; napi_get_array_length(env, v[1], &nb); std::vector<Block> B(nb); i64 ng = 0;
  for (uint32_t b = 0; b < nb; b++) { napi_value o; napi_get_element(env, v[1], b, &o); Block &q = B[b]; q.ne = (i64)js::num(env, js::get(env, o, "ne")); q.m = (int)js::num(env, js::get(env, o, "m")); q.eq = js::ints(env, js::get(env, o, "eq"), (size_t)(q.ne * q.m)); q.off = ng; ng += q.ne; }
  if (ng > 2147483000) return nullptr;
  /* equation -> elements that use it */
  Ints start((size_t)n + 1), blk((size_t)ng); std::fill(start.p, start.p + n + 1, 0);
  for (uint32_t b = 0; b < nb; b++) { std::fill(blk.p + B[b].off, blk.p + B[b].off + B[b].ne, (int)b); const i64 L = B[b].ne * B[b].m; const int *eq = B[b].eq; for (i64 q = 0; q < L; q++) if (eq[q] >= 0) { if (eq[q] >= n) throw std::string("la.pattern: equation " + std::to_string(eq[q]) + " is out of range (n = " + std::to_string(n) + ")"); start[eq[q] + 1]++; } }
  { i64 s = 0; for (int i = 0; i < n; i++) { s += start[i + 1]; if (s > 2147483000) return nullptr; start[i + 1] = (int)s; } }
  Ints inc((size_t)start[n]); { Ints nx((size_t)n); std::copy(start.p, start.p + n, nx.p); for (const Block &b : B) for (i64 e = 0, q = 0; e < b.ne; e++) for (int i = 0; i < b.m; i++, q++) if (b.eq[q] >= 0) inc[nx[b.eq[q]]++] = (int)(b.off + e); }
  /* equations next to each other with the same elements (the dofs of a node) share one list of neighbours */
  std::vector<unsigned char> join((size_t)n + 1, 0);
  chunks(n, 4096, [&](i64 a, i64 z) { for (i64 j = std::max<i64>(a, 1); j < z; j++) { const int s = start[j - 1], e = start[j], len = e - s; join[j] = len > 0 && start[j + 1] - e == len && !std::memcmp(inc.p + s, inc.p + e, (size_t)len * 4); } });
  VI lead; Ints of((size_t)n); for (int j = 0; j < n; j++) { if (!join[j]) lead.push_back(j); of[j] = (int)lead.size() - 1; }
  const int nl = (int)lead.size(); lead.push_back(n);
  /* the lists hold groups of equations, in rising order, from the group itself on */
  const int GR = 256; const i64 nc = (nl + GR - 1) / GR; std::vector<VI> part((size_t)nc); VI len(nl), rows(nl); std::atomic<i64> next{0}; std::atomic<bool> short_{false};
  par(std::max(1, threads()), [&](i64) {
    try {
      VI mark(nl, -1);
      for (i64 c; (c = next.fetch_add(1)) < nc;) {
        VI &P = part[(size_t)c];
        for (int g = (int)c * GR; g < std::min<i64>((c + 1) * GR, nl); g++) {
          const size_t s0 = P.size(); const int j = lead[g]; mark[g] = g; P.push_back(g);
          for (int q = start[j]; q < start[j + 1]; q++) { const int e = inc[q]; const Block &b = B[(size_t)blk[e]]; const int *eq = b.eq + (e - b.off) * b.m; for (int i = 0; i < b.m; i++) if (eq[i] >= j) { const int h = of[eq[i]]; if (mark[h] != g) { mark[h] = g; P.push_back(h); } } }
          std::sort(P.begin() + s0, P.end()); int r = 0; for (size_t q = s0; q < P.size(); q++) r += lead[P[q] + 1] - lead[P[q]]; len[g] = (int)(P.size() - s0); rows[g] = r;
        }
      }
    } catch (const std::bad_alloc &) { short_ = true; }
  });
  if (short_) throw std::bad_alloc();
  napi_value O; napi_create_object(env, &O); int *ptr = js::make<int>(env, O, "ptr", (size_t)n + 1); i64 tot = 0;
  for (int g = 0; g < nl; g++) for (int j = lead[g], r = rows[g]; j < lead[g + 1]; j++, r--) { ptr[j] = (int)tot; tot += r; if (tot > 2147483647) return nullptr; }
  ptr[n] = (int)tot; int *idx = js::make<int>(env, O, "idx", (size_t)tot);
  par(nc, [&](i64 c) { const VI &P = part[(size_t)c]; size_t at = 0; for (int g = (int)c * GR; g < std::min<i64>((c + 1) * GR, nl); at += len[g], g++) for (int j = lead[g]; j < lead[g + 1]; j++) { int *o = idx + ptr[j]; for (int r = j; r < lead[g + 1]; r++) *o++ = r; for (int q = 1; q < len[g]; q++) for (int r = lead[P[at + q]]; r < lead[P[at + q] + 1]; r++) *o++ = r; } });
  return O;
}
}  // namespace
napi_value orderFn(napi_env env, napi_callback_info i) { return js::safe<order>(env, i); }
napi_value guessFn(napi_env env, napi_callback_info i) { return js::safe<guess>(env, i); }
napi_value layoutFn(napi_env env, napi_callback_info i) { return js::safe<layout>(env, i); }
}  // namespace cw
