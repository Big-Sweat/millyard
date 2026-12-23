#include "js.h"
#define ELEM elemBase
#include "elem_impl.h"
namespace cw {
namespace {
const ElemKern &table() {
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
  static const bool fast = hasAvx2(); if (fast) return elemAvx2;
#endif
  return elemBase;
}
/* what TR.el.pack in js/elements.js hands over */
Table read(napi_env env, napi_value o, const char *k, int npe) {
  napi_value v = js::get(env, o, k); napi_valuetype t; napi_typeof(env, v, &t); Table T; if (t != napi_object) return T;
  T.n = (int)js::num(env, js::get(env, v, "n")); if (T.n < 1 || T.n > MAXG) throw std::string("too many points in an element");
  T.N = js::reals(env, js::get(env, v, "N"), (size_t)T.n * npe); T.dN = js::reals(env, js::get(env, v, "dN"), (size_t)T.n * npe * 3); T.w = js::reals(env, js::get(env, v, "w"), T.n); T.p = js::reals(env, js::get(env, v, "p"), (size_t)T.n * 3); return T;
}
Elem spec(napi_env env, napi_value o) {
  Elem E; auto f = [&](const char *k) { return js::num(env, js::get(env, o, k)); };
  E.npe = (int)f("npe"); E.im = (int)f("im"); E.vol = (int)f("vol"); E.keep = f("keep"); E.rho = f("rho"); if (E.npe < 3 || E.npe > 20 || E.im < 0 || E.im > 3 || E.vol < 0 || E.vol > 4) throw std::string("unknown element");
  const double *D = js::reals(env, js::get(env, o, "D"), 36); std::copy(D, D + 36, E.D);
  E.nd = (int)f("nd"); if (E.nd == 6) { E.ortho = f("ortho") > 0; E.th = f("th"); E.arm = f("arm"); E.g1 = f("g1"); E.g2 = f("g2"); E.m = read(env, o, "m", E.npe); if (!E.m.n || E.npe > 4) throw std::string("unknown element"); return E; }
  E.k = read(env, o, "k", E.npe); E.c = read(env, o, "c", E.npe); E.full = read(env, o, "full", E.npe); E.m = read(env, o, "m", E.npe); E.s = read(env, o, "s", E.npe); E.brick20 = E.full.n == 27;
  if (E.npe < 4 || !E.k.n || !E.m.n || !E.s.n || (E.im && !E.c.n)) throw std::string("an element table is missing");
  E.fit = js::reals(env, js::get(env, o, "fit"), (size_t)E.npe * E.s.n); return E;
}
void inRange(const int *c, i64 n, i64 top, bool holes) { std::atomic<bool> bad{false}; chunks(n, 65536, [&](i64 a, i64 b) { int mn = 0, mx = -1; for (i64 i = a; i < b; i++) { mn = std::min(mn, c[i]); mx = std::max(mx, c[i]); } if (mx >= top || (mn < 0 && !holes)) bad = true; }); if (bad) throw std::string("a number is out of range"); }
napi_value answer(napi_env env, i64 r) { napi_value v; napi_create_double(env, (double)r, &v); return v; }

/* elemAdd(spec, kind, X, conn, eq, ptr, idx, a, scale | null, f) */
napi_value addFn(napi_env env, napi_value *v, size_t n) {
  if (n < 10) throw std::string("elemAdd needs ten arguments");
  const Elem E = spec(env, v[0]); AddJob J; size_t nx, nc, np; J.E = &E; J.kind = (int)js::num(env, v[1]); J.X = js::reals(env, v[2], 0, &nx); J.conn = js::ints(env, v[3], 0, &nc); J.ne = (i64)nc / E.npe; J.eq = js::ints(env, v[4], nc * E.nd);
  J.ptr = js::ints(env, v[5], 1, &np); J.n = (i64)np - 1; J.idx = js::ints(env, v[6], J.ptr[J.n]); J.a = js::reals(env, v[7], J.ptr[J.n]); J.scale = js::given(env, v[8]) ? js::reals(env, v[8], (size_t)J.ne) : nullptr; J.f = js::num(env, v[9]);
  inRange(J.conn, (i64)nc, (i64)nx / 3, false); inRange(J.eq, (i64)nc * E.nd, J.n, true); const i64 r = table().add(J); if (r == -2) throw std::string("an element does not fit the pattern"); return answer(env, r);
}
/* elemMul(spec, kind, X, conn, dofs, v, out): out += matrix * v */
napi_value mulFn(napi_env env, napi_value *v, size_t n) {
  if (n < 7) throw std::string("elemMul needs seven arguments");
  const Elem E = spec(env, v[0]); MulJob J; size_t nx, nc, nf; J.E = &E; J.kind = (int)js::num(env, v[1]); J.X = js::reals(env, v[2], 0, &nx); J.conn = js::ints(env, v[3], 0, &nc); J.ne = (i64)nc / E.npe; J.dofs = js::ints(env, v[4], nc * E.nd); J.v = js::reals(env, v[5], 0, &nf); J.out = js::reals(env, v[6], nf); J.nf = (i64)nf;
  inRange(J.conn, (i64)nc, (i64)nx / 3, false); inRange(J.dofs, (i64)nc * E.nd, J.nf, false); return answer(env, table().mul(J));
}
/* elemStress(spec, X, conn, u, sig, eps | null): six numbers per element node, Float32Array or Float64Array */
napi_value stressFn(napi_env env, napi_value *v, size_t n) {
  if (n < 6) throw std::string("elemStress needs six arguments");
  const Elem E = spec(env, v[0]); if (E.nd != 3) throw std::string("elemStress is for solids");
  StressJob J; size_t nx, nc; J.E = &E; J.X = js::reals(env, v[1], 0, &nx); J.conn = js::ints(env, v[2], 0, &nc); J.ne = (i64)nc / E.npe; J.u = js::reals(env, v[3], nx); J.sf = J.ef = nullptr; J.sd = J.ed = nullptr;
  napi_typedarray_type t; if (!js::given(env, v[4])) throw std::string("an array is missing"); napi_get_typedarray_info(env, v[4], &t, nullptr, nullptr, nullptr, nullptr); const bool eps = js::given(env, v[5]);
  if (t == napi_float32_array) { J.sf = static_cast<float *>(js::raw(env, v[4], t, nc * 6)); if (eps) J.ef = static_cast<float *>(js::raw(env, v[5], t, nc * 6)); } else { J.sd = js::reals(env, v[4], nc * 6); if (eps) J.ed = js::reals(env, v[5], nc * 6); }
  inRange(J.conn, (i64)nc, (i64)nx / 3, false); return answer(env, table().stress(J));
}
void law(napi_env env, napi_value o, Law &L, NlJob &J) {
  auto f = [&](const char *k) { return js::num(env, js::get(env, o, k)); }; auto has = [&](const char *k) { return js::given(env, js::get(env, o, k)); };
  L.model = (int)f("model"); L.G = f("G"); L.K = f("K"); L.D = js::reals(env, js::get(env, o, "D"), 36); L.kin = f("kin") > 0; L.soft = f("soft") > 0; if (L.model < 0 || L.model > 3) throw std::string("unknown material");
  if (L.model == 1) { size_t n = 0; if (!has("pe")) throw std::string("a yielding material needs its curve"); L.pe = js::reals(env, js::get(env, o, "pe"), 1, &n); L.np = (int)n; L.ps = js::reals(env, js::get(env, o, "ps"), n); L.ph = js::reals(env, js::get(env, o, "ph"), n); }
  if (L.model == 3) { L.ogden = f("ogden") > 0; L.Kb = f("Kb"); if (L.ogden) { L.a1 = f("a1"); L.mu1 = f("mu1"); } else { L.C30 = f("C30"); const double *C = js::reals(env, js::get(env, o, "C"), 5); std::copy(C, C + 5, L.C); } }
  J.law = &L; J.at = (int)f("at"); J.ns = (int)f("ns"); J.alpha = f("alpha"); J.Tref = f("Tref"); J.large = f("large") > 0;
}
/* elemNl(spec, X, conn, dofs, u, h0, h1, T | null, f, eq | null, ptr, idx, a, push | null, kg | null) */
napi_value nlFn(napi_env env, napi_value *v, size_t n) {
  if (n < 9) throw std::string("elemNl needs more arguments");
  const Elem E = spec(env, v[0]); if (E.nd != 3) throw std::string("elemNl is for solids"); Law L; NlJob J{}; law(env, v[0], L, J); size_t nx, nc, nf, np; J.E = &E; J.X = js::reals(env, v[1], 0, &nx); J.conn = js::ints(env, v[2], 0, &nc); J.ne = (i64)nc / E.npe; J.dofs = js::ints(env, v[3], nc * 3); J.u = js::reals(env, v[4], 0, &nf);
  J.nf = (i64)nf; J.h0 = js::reals(env, v[5], (size_t)(J.ne * J.ns)); J.h1 = js::reals(env, v[6], (size_t)(J.ne * J.ns)); J.T = js::given(env, v[7]) ? js::reals(env, v[7], nx / 3) : nullptr; J.f = js::reals(env, v[8], nf);
  if (J.ns < J.at + 3 * E.im || J.at < E.k.n * 14) throw std::string("the history is too short");
  if (n > 12 && js::given(env, v[9])) { J.eq = js::ints(env, v[9], nc * 3); J.ptr = js::ints(env, v[10], 1, &np); J.n = (i64)np - 1; J.idx = js::ints(env, v[11], J.ptr[J.n]); J.a = js::reals(env, v[12], J.ptr[J.n]); inRange(J.eq, (i64)nc * 3, J.n, true); if (n > 14 && js::given(env, v[13])) { J.push = js::reals(env, v[13], nf); J.kg = js::reals(env, v[14], nf); } }
  inRange(J.conn, (i64)nc, (i64)nx / 3, false); inRange(J.dofs, (i64)nc * 3, J.nf, false); const i64 r = table().nonlinear(J); if (r == -2) throw std::string("an element does not fit the pattern"); return answer(env, r);
}
/* elemNlStress(spec, X, conn, dofs, u, history, T | null, sig, eps, epeq | null) */
napi_value nlStressFn(napi_env env, napi_value *v, size_t n) {
  if (n < 9) throw std::string("elemNlStress needs more arguments");
  const Elem E = spec(env, v[0]); if (E.nd != 3) throw std::string("elemNlStress is for solids"); Law L; NlJob J{}; law(env, v[0], L, J); size_t nx, nc, nf; J.E = &E; J.X = js::reals(env, v[1], 0, &nx); J.conn = js::ints(env, v[2], 0, &nc); J.ne = (i64)nc / E.npe; J.dofs = js::ints(env, v[3], nc * 3); J.u = js::reals(env, v[4], 0, &nf);
  J.nf = (i64)nf; J.h0 = js::reals(env, v[5], (size_t)(J.ne * J.ns)); J.T = js::given(env, v[6]) ? js::reals(env, v[6], nx / 3) : nullptr; J.sig = js::reals(env, v[7], nc * 6); J.eps = js::reals(env, v[8], nc * 6); J.epeq = n > 9 && js::given(env, v[9]) ? js::reals(env, v[9], nc) : nullptr;
  if (J.ns < J.at + 3 * E.im || J.at < E.k.n * 14) throw std::string("the history is too short");
  J.fit = js::reals(env, js::get(env, v[0], "fitK"), (size_t)E.npe * E.k.n); J.near = js::ints(env, js::get(env, v[0], "near"), (size_t)E.npe * 2); inRange(J.near, (i64)E.npe * 2, E.k.n, false);
  inRange(J.conn, (i64)nc, (i64)nx / 3, false); inRange(J.dofs, (i64)nc * 3, J.nf, false); return answer(env, table().stressNl(J));
}
}  // namespace
void elemEntries(napi_env env, napi_value exports) {
  const struct { const char *n; napi_callback f; } all[] = {{"elemAdd", js::safe<addFn>}, {"elemMul", js::safe<mulFn>}, {"elemStress", js::safe<stressFn>}, {"elemNl", js::safe<nlFn>}, {"elemNlStress", js::safe<nlStressFn>}};
  for (const auto &e : all) { napi_value f; napi_create_function(env, e.n, NAPI_AUTO_LENGTH, e.f, nullptr, &f); napi_set_named_property(env, exports, e.n, f); }
}
}  // namespace cw
