/* the impact kernel of src/explicit.c on all cores.
   Every sum over elements or contacts is added up in the order the browser version uses, so the motion comes out the same to the last bit
   on any number of cores; only the printed energy totals differ in the last digits.
   How forces reach the nodes: the elements are cut into pieces. A node that only one piece touches gets its forces directly. A corner on a
   node that several pieces share writes into a slot of its own, and the slots are added afterwards in element order. */
#include <vector>
#include "sim.h"
#include "vec2.h"
#include "bind.h"
#define CW_NATIVE 1
#define VL 2
#define EXPORT(n)
#define INL CW_INL
#define NOINL
#define PTR(T, i) (this->template at<T>((u4)(i)))
#define GROUPS , i4 g0_, i4 g1_, const i4 *to_, Acc &acc_
#define FIRST(n) g0_
#define LAST(n) ((n) < g1_ ? (n) : g1_)
#define SUM(v) acc_.v
#define FAILED acc_.err = 1
#define DEST(c, k) (to_ + (k))
#define BEAM_END(a, k) 3 * to_[k]
#define NODES(i, n) { chunks(n, 6144, [&](i64 a_, i64 b_) { for (i4 i = (i4)a_; i < (i4)b_; i++)
#define NODES_END }); }
#define SLAVES(k, n) { hits.resize((size_t)(n) / 48 + 1); chunks(n, 48, [&](i64 a_, i64 b_) { std::vector<Hit> &hit_ = hits[a_ / 48]; hit_.clear(); for (i4 k = (i4)a_; k < (i4)b_; k++)
#define SLAVES_END }); addHits(fc, pf, dt); }
#define FACES(k, n) { found.resize((size_t)(n) / 32 + 1); for (auto &f_ : found) f_.clear(); chunks(n, 32, [&](i64 a_, i64 b_) { std::vector<Pair> &fnd_ = found[a_ / 32]; for (i4 k = (i4)a_; k < (i4)b_; k++)
#define FACES_END }); for (auto &f_ : found) for (const Pair &p_ : f_) { if (nPairs >= maxPairs) { lost++; continue; } pn[nPairs] = p_.n; ps[nPairs] = p_.f; pd[nPairs] = p_.s; nPairs++; } }
#define PUSH_PAIR(n, f, s) fnd_.push_back({n, f, s})
#define ADD_STIFF(s, q, W, raw) hit_.push_back({s, {q[0], q[1], q[2], q[3]}, -1, -1, 0, {W[0], W[1], W[2], W[3]}, {0, 0, 0}, raw})
#define ADD_PUSH(s, q, W, F) hit_.back().push = 1; for (i4 j = 0; j < 3; j++) hit_.back().F[j] = F[j]
#define ADD_PAIR(a, b, F) if (a != b) { hit_.back().pa = a; hit_.back().pb = b; }
#define FAR_OUT { away = 1; break; }                                          /* see src/explicit.c */
#define NEAR_WALL(L, n, w) if (n > 20000) L = nearWall(L, &n, w)
namespace cw {
typedef double f8; typedef int i4; typedef unsigned u4; typedef unsigned char u1;
namespace {
struct Acc { f8 ie = 0, hg = 0, w2 = 0; int err = 0; };
struct Explicit : Sim {
  struct Hit { i4 s, q[4], pa, pb, push; f8 W[4], F[3], raw; };
  struct Pair { i4 n, f, s; };
  struct Piece { i4 b, g0, g1; };
  i4 *I = nullptr; f8 *D = nullptr;
  std::vector<std::vector<Hit>> hits; std::vector<std::vector<Pair>> found;
  std::vector<Piece> pieces; std::vector<std::vector<i4>> dest; std::vector<i4> near_;
  std::vector<i4> shNode, shAt, shList, voList; i4 nSlot = 0; /* shared nodes and their slots, in the order of the forces and of the volumes */
  Any alloc(uint64_t n) { return Any{take(n, 4294901760ull)}; }

#pragma push_macro("static")
#define static
#if !defined(_MSC_VER) || defined(__clang__)
#define BUILTINS 1
#else
#define __builtin_sqrt std::sqrt
#define __builtin_fabs std::fabs
#endif
#include "../../../src/explicit.c"
#pragma pop_macro("static")
#undef DOT

  void open() { I = alloc(4 * (I_COUNT + 8)); D = alloc(8 * (D_COUNT + 8)); std::memset(I, 0, 4 * (I_COUNT + 8)); std::memset(D, 0, 8 * (D_COUNT + 8)); }
  void failed() {}
  u4 x_alloc(u4 n) { try { return handle(alloc(n).p); } catch (const Oom &) { return 0; } }

  void addHits(f8 *fc, f8 *pf, f8 dt) {
    for (auto &list : hits) {
      for (const Hit &h : list) {
        kNow[h.s] += h.raw; for (i4 i = 0; i < 4; i++) kNow[h.q[i]] += h.raw * h.W[i] * h.W[i];
        if (!h.push) continue;
        for (i4 j = 0; j < 3; j++) { fc[3 * h.s + j] += h.F[j]; for (i4 i = 0; i < 4; i++) fc[3 * h.q[i] + j] -= h.W[i] * h.F[j]; }
        if (h.pa >= 0) for (i4 j = 0; j < 3; j++) { pf[3 * h.pa + j] += h.F[j] * dt; pf[3 * h.pb + j] -= h.F[j] * dt; }
      }
      list.clear();
    }
  }
  /* the nodes behind a wall's plane, in their old order */
  const i4 *nearWall(const i4 *L, i4 *n, const f8 *w) {
    const f8 *x = PTR(f8, I[I_X]); const i64 g = 8192; std::vector<i4> cnt((size_t)(*n / g + 1), 0); near_.resize(*n);
    chunks(*n, g, [&](i64 a, i64 b) { i4 k = 0; for (i64 q = a; q < b; q++) { const f8 *p = x + 3 * L[q]; const f8 r[3] = {p[0] - w[0], p[1] - w[1], p[2] - w[2]}; if (r[0] * w[3] + r[1] * w[4] + r[2] * w[5] < 0) near_[a + k++] = L[q]; } cnt[a / g] = k; });
    i4 m = 0; for (i64 c = 0; c * g < *n; c++) { if (m != c * g) std::memmove(&near_[m], &near_[c * g], 4 * (size_t)cnt[c]); m += cnt[c]; }
    *n = m; return near_.data();
  }
  void move(f8 dt, const f8 *g, f8 *ce, f8 *we, f8 *ke, f8 *wg) {
    f8 *x = PTR(f8, I[I_X]); const f8 *v = PTR(f8, I[I_V]), *vo = PTR(f8, I[I_VO]), *fc = PTR(f8, I[I_FC]), *fe = PTR(f8, I[I_FE]), *m = PTR(f8, I[I_MASS]), *mi = PTR(f8, I[I_MINV]);
    const i64 G = 2048, nn = I[I_NN]; std::vector<f8> s((size_t)(4 * (nn / G + 1)), 0.0);
    chunks(nn, G, [&](i64 a, i64 b) {
      f8 c = 0, e = 0, k_ = 0, w = 0;
      for (i64 i = a; i < b; i++) {
        if (mi[i] == 0) continue;
        const i64 k = 3 * i; const f8 a0 = v[k] + vo[k], a1 = v[k + 1] + vo[k + 1], a2 = v[k + 2] + vo[k + 2];
        c += fc[k] * a0 + fc[k + 1] * a1 + fc[k + 2] * a2; e += fe[k] * a0 + fe[k + 1] * a1 + fe[k + 2] * a2;
        k_ += m[i] * (v[k] * vo[k] + v[k + 1] * vo[k + 1] + v[k + 2] * vo[k + 2]); w += m[i] * (g[0] * a0 + g[1] * a1 + g[2] * a2);
        x[k] += v[k] * dt; x[k + 1] += v[k + 1] * dt; x[k + 2] += v[k + 2] * dt;
      }
      f8 *o = &s[4 * (a / G)]; o[0] = c; o[1] = e; o[2] = k_; o[3] = w;
    });
    for (size_t i = 0; i < s.size(); i += 4) { *ce += s[i]; *we += s[i + 1]; *ke += s[i + 2]; *wg += s[i + 3]; }
  }

  /* cuts the elements into pieces and gives every corner its place. Called once, before the first pass */
  void share() {
    const i4 nn = I[I_NN], nB = I[I_NB], T = threads(); i64 all = 0;
    pieces.clear(); dest.assign(nB, {}); shNode.clear(); shAt.assign(1, 0); shList.clear(); voList.clear(); nSlot = 0;
    auto rec = [&](i4 b) { return PTR(i4, I[I_BI]) + B_SIZE * b; };
    auto groups = [&](const i4 *bi) { return bi[B_TYPE] == T_BEAM ? bi[B_NE] : (bi[B_NE] + 1) / 2; };
    auto weight = [&](const i4 *bi) { return bi[B_TYPE] == T_HEX8 ? 6 : bi[B_TYPE] == T_BEAM ? 1 : 2; };
    for (i4 b = 0; b < nB; b++) all += (i64)groups(rec(b)) * weight(rec(b));
    const bool many = T > 1 && all > 200; const i64 want = many ? std::max<i64>(32, all / (4 * T) + 1) : all + 1;
    for (i4 b = 0; b < nB; b++) { const i4 *bi = rec(b), n = groups(bi); const i64 step = std::max<i64>(1, want / weight(bi)); for (i64 g = 0; g < n; g += step) pieces.push_back({b, (i4)g, (i4)std::min<i64>(n, g + step)}); }
    /* corners of a group in the order their forces are added */
    auto walk = [&](const i4 *bi, i4 g, auto &&f) {
      const i4 t = bi[B_TYPE], m = bi[B_NPE];
      if (t == T_BEAM) { f(2 * g, 0); f(2 * g + 1, 1); return; }
      const i4 at = 2 * m * g;
      if (t == T_HEX1 || t == T_HEX8) for (i4 k = 0; k < 4; k++) for (i4 l = 0; l < 2; l++) { f(at + 8 * l + k, l); f(at + 8 * l + k + 4, l); }
      else for (i4 a = 0; a < m; a++) for (i4 l = 0; l < 2; l++) f(at + m * l + a, l);
    };
    std::vector<i4> owner(nn, -1), slots;                       /* -1 untouched, -2 shared, else the piece */
    if (many) for (size_t p = 0; p < pieces.size(); p++) { const i4 *bi = rec(pieces[p].b), *c = PTR(i4, bi[B_CONN]); for (i4 g = pieces[p].g0; g < pieces[p].g1; g++) walk(bi, g, [&](i4 k, i4) { i4 &o = owner[c[k]]; if (o == -1) o = (i4)p; else if (o != (i4)p) o = -2; }); }
    struct Ref { i4 node, slot; bool tet; i4 k; };
    std::vector<Ref> refs;
    for (const Piece &p : pieces) {
      const i4 *bi = rec(p.b), *c = PTR(i4, bi[B_CONN]); auto &d = dest[p.b]; const i4 per = bi[B_TYPE] == T_BEAM ? 2 : 2 * bi[B_NPE];
      if (d.empty()) d.assign(c, c + (size_t)per * groups(bi));
      for (i4 g = p.g0; g < p.g1; g++) walk(bi, g, [&](i4 k, i4) { if (owner[c[k]] == -2) { d[k] = nn + nSlot; refs.push_back({c[k], nSlot, bi[B_TYPE] == T_TET4, k}); nSlot++; } });
    }
    std::vector<i4> cnt(nn + 1, 0); for (const Ref &r : refs) cnt[r.node + 1]++;
    for (i4 i = 0; i < nn; i++) if (cnt[i + 1]) { shNode.push_back(i); shAt.push_back(shAt.back() + cnt[i + 1]); }
    for (i4 i = 0; i < nn; i++) cnt[i + 1] += cnt[i];
    shList.resize(refs.size()); std::vector<i4> key(refs.size()); for (const Ref &r : refs) { const i4 at = cnt[r.node]++; shList[at] = r.slot; key[at] = r.tet ? r.k : -1; }
    /* the volumes of tetrahedra are added element by element, not corner by corner */
    voList = shList; for (size_t s = 0; s + 1 < shAt.size(); s++) for (i4 i = shAt[s] + 1; i < shAt[s + 1]; i++) if (key[i] >= 0 && key[i - 1] >= 0 && key[i - 1] / 8 == key[i] / 8 && key[i - 1] > key[i]) { std::swap(voList[i], voList[i - 1]); std::swap(key[i], key[i - 1]); }
    if (!nSlot) return;
    const u4 n = (u4)(nn + nSlot);
    I[I_FI] = (i4)handle(alloc(24ull * n).p); std::memset(PTR(f8, I[I_FI]), 0, 24ull * n);
    if (I[I_MOM]) I[I_MOM] = (i4)handle(alloc(24ull * n).p);
    if (I[I_NTETN]) { I[I_NVA] = (i4)handle(alloc(8ull * n).p); I[I_NVB] = (i4)handle(alloc(8ull * n).p); std::memset(PTR(f8, I[I_NVA]), 0, 8ull * n); std::memset(PTR(f8, I[I_NVB]), 0, 8ull * n); }
  }
  void elements(f8 dt) {
    const i4 nn = I[I_NN]; const i64 all = 3 * (i64)(nn + nSlot); f8 *fi = PTR(f8, I[I_FI]), *mo = PTR(f8, I[I_MOM]);
    chunks(all, 24576, [&](i64 a, i64 b) { std::memset(fi + a, 0, (size_t)(b - a) * 8); if (mo) std::memset(mo + a, 0, (size_t)(b - a) * 8); });
    const i4 *BI = PTR(i4, I[I_BI]); const i64 ns = (i64)shNode.size(); std::vector<Acc> acc(pieces.size());
    if (I[I_NTETN]) {
      f8 *na = PTR(f8, I[I_NVA]), *nb = PTR(f8, I[I_NVB]), *pr = PTR(f8, I[I_NPR]), *kp = PTR(f8, I[I_NVP]); const i4 *tn = PTR(i4, I[I_TETNODES]);
      NODES(k, I[I_NTETN]) na[tn[k]] = nb[tn[k]] = 0; NODES_END
      chunks(nSlot, 16384, [&](i64 a, i64 b) { std::memset(na + nn + a, 0, (size_t)(b - a) * 8); std::memset(nb + nn + a, 0, (size_t)(b - a) * 8); });
      par((i64)pieces.size(), [&](i64 p) { const Piece &q = pieces[p]; const i4 *bi = BI + B_SIZE * q.b; if (bi[B_TYPE] == T_TET4) tetVolumes(bi, q.g0, 2 * q.g1, dest[q.b].data(), acc[p]); });
      chunks(ns, 512, [&](i64 a, i64 b) { for (i64 s = a; s < b; s++) { f8 u = na[shNode[s]], v = nb[shNode[s]]; for (i4 k = shAt[s]; k < shAt[s + 1]; k++) { u += na[nn + voList[k]]; v += nb[nn + voList[k]]; } na[shNode[s]] = u; nb[shNode[s]] = v; } });
      chunks(I[I_NTETN], 1024, [&](i64 a, i64 b) { for (i64 k = a; k < b; k++) { const i4 n = tn[k]; const f8 J = nb[n] > 0 ? na[n] / nb[n] : 1, K = kp[n]; pr[n] = K < 0 ? -K * (J - 1) : K * mlog(J > 1e-3 ? J : 1e-3); } });
    }
    par((i64)pieces.size(), [&](i64 p) {
      const Piece &q = pieces[p]; const i4 *bi = BI + B_SIZE * q.b, *to = dest[q.b].data(); Acc a;
      switch (bi[B_TYPE]) {
        case T_HEX1: hex1(bi, dt, q.g0, q.g1, to, a); break;
        case T_HEX8: hex8(bi, dt, q.g0, q.g1, to, a); break;
        case T_TET4: tet4(bi, dt, q.g0, q.g1, to, a); break;
        case T_SHL4: shell4(bi, dt, q.g0, q.g1, to, a); break;
        case T_SHL3: shell3(bi, dt, q.g0, q.g1, to, a); break;
        case T_BEAM: beam2(bi, dt, q.g0, q.g1, to, a); break;
      }
      acc[p] = a;
    });
    chunks(ns, 512, [&](i64 a, i64 b) { for (i64 s = a; s < b; s++) for (f8 *f : {fi, mo}) { if (!f) continue; f8 *o = f + 3 * (i64)shNode[s]; for (i4 k = shAt[s]; k < shAt[s + 1]; k++) { const f8 *t = f + 3 * (i64)(nn + shList[k]); o[0] += t[0]; o[1] += t[1]; o[2] += t[2]; } } });
    g_ie = g_hg = g_w2 = 0;
    for (const Acc &a : acc) { g_ie += a.ie; g_hg += a.hg; g_w2 = dmax(g_w2, a.w2); if (a.err) I[I_ERR] |= 1; }
    D[D_IE] += g_ie; D[D_HG] += g_hg;
  }
};
const Entry list[] = {
  {"ints", Bind<&Explicit::ints>::call}, {"dbls", Bind<&Explicit::dbls>::call}, {"counts", Bind<&Explicit::counts>::call}, {"alloc", Bind<&Explicit::x_alloc>::call},
  {"init", Bind<&Explicit::init>::call}, {"run", Bind<&Explicit::run>::call}, {"research", Bind<&Explicit::research>::call}};
}  // namespace
napi_value newExplicit(napi_env env, napi_callback_info info) { return create<Explicit>(env, info, list, sizeof list / sizeof *list); }
}  // namespace cw
