/* Cribwork native engine: the steps of mg.h as functions for js/gpu.js. They take that file's own objects (a level, a sliced matrix, a shape) and fill its arrays in place. */
#include <node_api.h>
#include <memory>
#include <string>
#include <thread>
#include "mg.h"
namespace cw {
namespace {
struct Call {
  napi_env env; napi_value v[8]; size_t n = 8;
  Call(napi_env e, napi_callback_info i) : env(e) { napi_get_cb_info(e, i, &n, v, nullptr, nullptr); }
  double num(int i) const { double d = 0; napi_get_value_double(env, v[i], &d); return d; }
  napi_value at(napi_value o, const char *k) const { napi_value r; if (napi_get_named_property(env, o, k, &r) != napi_ok) throw std::string("an object is missing"); return r; }
  double num(napi_value o, const char *k) const { double d = 0; napi_get_value_double(env, at(o, k), &d); return d; }
  template <class T> T *list(napi_value a, i64 need) const { /* null for null and undefined; otherwise the right kind and long enough */
    bool is = false; napi_is_typedarray(env, a, &is); if (!is) { if (need > 0) throw std::string("an array is missing"); return nullptr; }
    napi_typedarray_type t; size_t len = 0; void *p = nullptr; napi_get_typedarray_info(env, a, &t, &len, &p, nullptr, nullptr); if (t != kind((T *)nullptr)) throw std::string("wrong kind of array"); if ((i64)len < need) throw std::string("array too short"); return static_cast<T *>(p);
  }
  template <class T> T *list(napi_value o, const char *k, i64 need) const { return list<T>(at(o, k), need); }
  static napi_typedarray_type kind(double *) { return napi_float64_array; } static napi_typedarray_type kind(float *) { return napi_float32_array; } static napi_typedarray_type kind(int *) { return napi_int32_array; }
  static napi_typedarray_type kind(uint32_t *) { return napi_uint32_array; } static napi_typedarray_type kind(uint16_t *) { return napi_uint16_array; } static napi_typedarray_type kind(uint8_t *) { return napi_uint8_array; }
};
/* arrays made on the way become properties of the object that is returned */
struct Made : Out {
  napi_env env; napi_value o; explicit Made(napi_env e) : env(e) { napi_create_object(e, &o); }
  void *take(const char *name, int k, i64 n) override {
    static const napi_typedarray_type T[] = {napi_int32_array, napi_uint32_array, napi_uint8_array, napi_float32_array, napi_float64_array}; static const int W[] = {4, 4, 1, 4, 8};
    void *p = nullptr; napi_value b, t; if (napi_create_arraybuffer(env, (size_t)n * W[k], &p, &b) != napi_ok || napi_create_typedarray(env, T[k], (size_t)n, b, 0, &t) != napi_ok) { napi_value x; bool is = false; napi_is_exception_pending(env, &is); if (is) napi_get_and_clear_last_exception(env, &x); throw std::bad_alloc(); }
    napi_set_named_property(env, o, name, t); return p;
  }
  void put(const char *k, double d) { napi_value v; napi_create_double(env, d, &v); napi_set_named_property(env, o, k, v); }
};
typedef napi_value (*Fn)(Call &);
template <Fn F> napi_value safe(napi_env env, napi_callback_info info) {
  try { Call a(env, info); return F(a); }
  catch (const std::string &s) { napi_throw_error(env, "ENATIVE", s.c_str()); }
  catch (const std::bad_alloc &) { napi_throw_error(env, "ENOMEM", "out of memory"); }
  catch (const std::exception &x) { napi_throw_error(env, "ENATIVE", x.what()); }
  return nullptr;
}
napi_value num(napi_env e, double d) { napi_value v; napi_create_double(e, d, &v); return v; }

struct Sliced { Ell E; std::vector<Slab> slabs; };
void sliced(const Call &c, napi_value o, Sliced &S) {
  Ell &E = S.E; E.rows = (i64)c.num(o, "rows"); E.bs = (int)c.num(o, "bs"); const i64 bb = E.bs * E.bs, ns = (E.rows + 31) / 32; E.len = c.list<int>(o, "len", E.rows); E.of = c.list<uint16_t>(o, "chunkOf", ns);
  napi_value all = c.at(o, "chunks"); uint32_t k = 0; napi_get_array_length(c.env, all, &k); S.slabs.resize(k);
  for (uint32_t i = 0; i < k; i++) {
    napi_value q; napi_get_element(c.env, all, i, &q); Slab &s = S.slabs[i]; s.s0 = (i64)c.num(q, "s0"); s.r0 = (i64)c.num(q, "r0"); s.r1 = (i64)c.num(q, "r1"); const i64 m = (s.r1 - s.r0 + 31) / 32; s.sp = c.list<uint32_t>(q, "sp", m + 1); s.cols = c.list<uint32_t>(q, "cols", s.sp[m]);
    napi_value v = c.at(q, "vals"); napi_typedarray_type t; bool is = false; napi_is_typedarray(c.env, v, &is); if (!is) throw std::string("a matrix without values"); napi_get_typedarray_info(c.env, v, &t, nullptr, nullptr, nullptr, nullptr);
    E.wide = t == napi_float64_array; s.f = nullptr; s.d = nullptr; if (E.wide) s.d = c.list<double>(v, s.sp[m] * bb); else s.f = c.list<float>(v, s.sp[m] * bb);
  }
  E.slab = S.slabs.data();
}
struct Lev : Level { Sliced mat; };
/* want: 1 the matrix and its diagonal, 2 the block inverses, 4 the near-null space, 8 the row sums, 16 what is held, 32 the pairs behind a coarse matrix */
void level(const Call &c, napi_value o, int want, Lev &L) {
  L.nb = (i64)c.num(o, "nb"); L.nu = (i64)c.num(o, "nu"); L.n2 = (i64)c.num(o, "n2"); L.bs = (int)c.num(o, "bs"); L.nk = (int)c.num(o, "nk"); L.dc = L.n2 ? 2 : 1; const i64 m = L.nb * L.bs; if (L.nk != 1 && L.nk != 3 && L.nk != 6) L.nk = 1;
  if (want & 32) { napi_value t = c.at(o, "pairs"); napi_valuetype k; napi_typeof(c.env, t, &k); if (k == napi_object) { Pairs &P = L.C; P.cp = c.list<int>(t, "cp", L.nu + 1); const i64 m2 = P.cp[L.nu]; P.cj = c.list<int>(t, "cj", m2); P.cv = c.list<double>(t, "cv", m2 * L.nk * L.nk); P.lp = c.list<int>(t, "lp", L.nu + 1); P.li = c.list<int>(t, "li", P.lp[L.nu]); P.ls = c.list<int>(t, "ls", P.lp[L.nu]); } }
  if (want & 1) { sliced(c, c.at(o, "A"), L.mat); L.A = L.mat.E; L.D = c.list<double>(o, "D", m * L.bs); } if (want & 2) L.I = c.list<float>(o, "I", m * L.bs * L.dc); if (want & 4) L.B = c.list<double>(o, "B", m * L.nk); if (want & 8) L.S = c.list<float>(o, "S", m * L.bs); if (want & 16) L.held = c.list<uint8_t>(o, "held", m);
}
void shape(const Call &c, napi_value o, Shape &S) {
  S.n = (i64)c.num(o, "n"); S.nb = (i64)c.num(o, "nb"); S.nu = (i64)c.num(o, "nu"); S.n2 = (i64)c.num(o, "n2"); S.bs = (int)c.num(o, "bs"); napi_value m = c.at(o, "map");
  S.at = c.list<int>(o, "at", S.nb); S.comp = c.list<uint8_t>(o, "comp", S.n); S.first = c.list<int>(m, "first", S.bs == 1 ? 0 : S.nb + 1); S.kind = c.list<uint8_t>(o, "kind", S.nb); S.node = c.list<int>(o, "node", S.nu); S.held = c.list<uint8_t>(o, "held", S.nb * S.bs);
  S.back = c.list<int>(m, "back", S.nb); S.rp = c.list<int>(m, "rp", S.nb + 1); S.blk = c.list<int>(m, "blk", S.rp[S.nb]); S.src = c.list<int>(m, "src", S.rp[S.nb]); S.odd = c.list<int>(m, "odd", 0);
}

/* (pattern, nodes, directions, positions, block size) -> the shape js/gpu.js works with, or null when the pattern isn't one this can read */
napi_value shapeFn(Call &c) {
  const i64 n = (i64)c.num(c.v[0], "n"); const int *ptr = c.list<int>(c.v[0], "ptr", n + 1), *idx = c.list<int>(c.v[0], "idx", ptr[n]); const int bs = (int)c.num(4); const int *nodes = c.list<int>(c.v[1], bs == 3 ? n : 0); const uint8_t *dirs = c.list<uint8_t>(c.v[2], bs == 3 ? n : 0);
  Made o(c.env); Shape S; if (!mgShape(n, ptr, idx, nodes, dirs, c.list<double>(c.v[3], 0), bs, o, S)) { napi_value z; napi_get_null(c.env, &z); return z; }
  o.put("n", (double)n); o.put("nb", (double)S.nb); o.put("nu", (double)S.nu); o.put("n2", (double)S.n2); o.put("bs", bs); o.put("wide", S.wide); return o.o;
}
napi_value fineFn(Call &c) { const i64 n = (i64)c.num(c.v[0], "n"); const int *ptr = c.list<int>(c.v[0], "ptr", n + 1), *idx = c.list<int>(c.v[0], "idx", ptr[n]); Shape S; shape(c, c.v[2], S); Lev L; level(c, c.v[3], 1 | 8, L); return num(c.env, mgFine(S, ptr, idx, c.list<double>(c.v[1], ptr[n]), L)); }
napi_value jacobiFn(Call &c) { Lev L; level(c, c.v[0], 3, L); mgJacobi(L); return nullptr; }
napi_value modesFn(Call &c) { Shape S; shape(c, c.v[0], S); const int nk = (int)c.num(2); mgModes(S, c.list<double>(c.v[1], 0), nk, c.list<double>(c.v[3], S.nb * S.bs * nk)); return nullptr; }
napi_value topFn(Call &c) { Lev L; level(c, c.v[0], 3 | 16, L); return num(c.env, mgTop(L, (int)c.num(1))); }
napi_value strongFn(Call &c) { /* for the tests: packed the way JavaScript has it */
  Lev L; level(c, c.v[0], 1, L); Ties T; mgStrong(L, c.num(1), T); Made o(c.env); int *sp = static_cast<int *>(o.take("sp", 0, L.nu + 1)); for (i64 u = 0; u < L.nu; u++) sp[u + 1] = sp[u] + T.cnt[u]; int *si = static_cast<int *>(o.take("si", 0, sp[L.nu])); float *sw = static_cast<float *>(o.take("sw", 3, sp[L.nu])); uint8_t *lone = static_cast<uint8_t *>(o.take("lone", 2, L.nu));
  for (i64 u = 0; u < L.nu; u++) { lone[u] = T.lone[u]; for (int k = 0; k < T.cnt[u]; k++) { si[sp[u] + k] = T.si[T.beg[u] + k]; sw[sp[u] + k] = T.st[T.beg[u] + k]; } } return o.o;
}
/* mgTiesStart(level, theta, steps) -> { g, ms, ls, job } sets off on threads of its own, so that JavaScript can send the level to the card meanwhile.
   mgTiesEnd(that) waits and adds top, na and theta. The arrays of the level must stay alive in between. */
struct TiesJob { Lev L; std::thread run; double theta = 0, top = 1; i64 na = 0; bool oom = false; ~TiesJob() { if (run.joinable()) run.join(); } };
napi_value tiesStartFn(Call &c) {
  std::unique_ptr<TiesJob> j(new TiesJob); level(c, c.v[0], 3 | 16, j->L); const i64 nu = j->L.nu; Made o(c.env); int *g = static_cast<int *>(o.take("g", 0, nu)), *ms = static_cast<int *>(o.take("ms", 0, nu + 1)), *ls = static_cast<int *>(o.take("ls", 0, nu)); j->theta = c.num(1); const int steps = (int)c.num(2); TiesJob *q = j.get(); threads();
  napi_value h; if (napi_create_external(c.env, q, [](napi_env, void *p, void *) { delete static_cast<TiesJob *>(p); }, nullptr, &h) != napi_ok) throw std::bad_alloc(); j.release(); napi_set_named_property(c.env, o.o, "job", h);
  q->run = std::thread([=] { try { q->na = mgTies(q->L, steps, q->theta, q->top, g, ms, ls); } catch (...) { q->oom = true; } }); return o.o;
}
napi_value tiesEndFn(Call &c) {
  void *p = nullptr; if (napi_get_value_external(c.env, c.at(c.v[0], "job"), &p) != napi_ok || !p) throw std::string("no such job"); TiesJob &j = *static_cast<TiesJob *>(p); if (j.run.joinable()) j.run.join(); if (j.oom) throw std::bad_alloc();
  Made o(c.env); o.o = c.v[0]; o.put("na", (double)j.na); o.put("theta", j.theta); o.put("top", j.top); return o.o;
}
napi_value tentativeFn(Call &c) { Lev L; level(c, c.v[0], 4, L); const i64 na = (i64)c.num(1); const int *ms = c.list<int>(c.v[2], na + 1); mgTentative(L, na, ms, c.list<int>(c.v[3], ms[na]), c.list<double>(c.v[4], L.nb * L.bs * L.nk), c.list<double>(c.v[5], na * L.nk * L.nk)); return nullptr; }
napi_value reachFn(Call &c) { Lev L; level(c, c.v[0], 1, L); mgReach(L, c.list<int>(c.v[1], L.nu), (i64)c.num(2), c.list<int>(c.v[3], L.nb)); return nullptr; }
void transfer(const Call &c, napi_value o, Sliced &S) { sliced(c, o, S); if (S.E.wide) throw std::string("wrong kind of array"); }
napi_value smoothFn(Call &c) { Lev L; level(c, c.v[0], 3, L); Sliced P; transfer(c, c.v[5], P); mgSmooth(L, c.list<int>(c.v[1], L.nu), (i64)c.num(2), c.list<double>(c.v[3], L.nb * L.bs * L.nk), c.num(4), P.E); return nullptr; }
napi_value tripleFn(Call &c) { Lev L; level(c, c.v[0], 1 | 32, L); Sliced P; transfer(c, c.v[2], P); Made o(c.env); mgTriple(L, (i64)c.num(1), P.E, o); return o.o; }
napi_value coarseFn(Call &c) { Lev C; level(c, c.v[0], 1 | 8 | 16 | 32, C); if (C.A.wide || !C.C.cp) throw std::string("wrong kind of array"); mgCoarse(C); return nullptr; }
napi_value turnFn(Call &c) { Sliced P; transfer(c, c.v[0], P); Made o(c.env); mgTurn(P.E, (i64)c.num(1), (int)c.num(2), o); return o.o; }
napi_value transposeFn(Call &c) { Sliced P, R; transfer(c, c.v[0], P); transfer(c, c.v[4], R); const i64 na = (i64)c.num(1); const int *at = c.list<int>(c.v[3], "at", na + 1); mgTranspose(P.E, na, (int)c.num(2), at, c.list<double>(c.v[3], "k", at[na]), R.E); return nullptr; }
napi_value denseFn(Call &c) { Lev L; level(c, c.v[0], 1 | 32, L); const i64 n = L.nb * L.bs; const bool ok = mgDense(L, c.list<float>(c.v[1], n * n)); napi_value v; napi_get_boolean(c.env, ok, &v); return v; }
napi_value narrowFn(Call &c) { size_t n = 0; napi_get_typedarray_info(c.env, c.v[0], nullptr, &n, nullptr, nullptr, nullptr); const double *a = c.list<double>(c.v[0], 0); float *b = c.list<float>(c.v[1], (i64)n); const MgKern &K = mgKern(); if (n) chunks((i64)n, 1 << 16, [&](i64 i, i64 e) { K.narrow(a + i, b + i, e - i); }); return nullptr; }
i64 size(const Call &c, int i) { size_t n = 0; bool is = false; napi_is_typedarray(c.env, c.v[i], &is); if (is) napi_get_typedarray_info(c.env, c.v[i], nullptr, &n, nullptr, nullptr, nullptr); return (i64)n; }
napi_value loadFn(Call &c) { const i64 n = size(c, 0); mgLoad(n, c.list<double>(c.v[0], n), c.list<uint32_t>(c.v[1], n), c.num(2), c.list<float>(c.v[3], n)); return nullptr; }
napi_value takeFn(Call &c) { const i64 n = size(c, 3); return num(c.env, mgTake(n, c.list<float>(c.v[0], n), c.list<uint32_t>(c.v[1], n), c.num(2), c.list<double>(c.v[3], n), c.list<double>(c.v[4], n))); }
napi_value aimFn(Call &c) { const i64 n = size(c, 0); return num(c.env, mgAim(n, c.list<double>(c.v[0], n), c.num(1), c.list<double>(c.v[2], n), c.list<double>(c.v[3], n))); }
napi_value moveFn(Call &c) { const i64 n = size(c, 1); return num(c.env, mgMove(n, c.num(0), c.list<double>(c.v[1], n), c.list<double>(c.v[2], n), c.list<double>(c.v[3], n), c.list<double>(c.v[4], n))); }
napi_value lessFn(Call &c) { const i64 n = size(c, 0); return num(c.env, mgLess(n, c.list<double>(c.v[0], n), c.list<double>(c.v[1], n), c.list<double>(c.v[2], n))); }
}  // namespace

void mgExports(napi_env env, napi_value exports) {
  const struct { const char *n; napi_callback f; } all[] = {
    {"mgShape", safe<shapeFn>}, {"mgFine", safe<fineFn>}, {"mgJacobi", safe<jacobiFn>}, {"mgModes", safe<modesFn>}, {"mgTop", safe<topFn>}, {"mgStrong", safe<strongFn>}, {"mgTiesStart", safe<tiesStartFn>}, {"mgTiesEnd", safe<tiesEndFn>}, {"mgTentative", safe<tentativeFn>}, {"mgSmooth", safe<smoothFn>},
    {"mgTriple", safe<tripleFn>}, {"mgCoarse", safe<coarseFn>}, {"mgReach", safe<reachFn>}, {"mgTurn", safe<turnFn>}, {"mgTranspose", safe<transposeFn>}, {"mgDense", safe<denseFn>}, {"mgNarrow", safe<narrowFn>},
    {"mgLoad", safe<loadFn>}, {"mgTake", safe<takeFn>}, {"mgAim", safe<aimFn>}, {"mgMove", safe<moveFn>}, {"mgLess", safe<lessFn>}};
  for (const auto &e : all) { napi_value f; napi_create_function(env, e.n, NAPI_AUTO_LENGTH, e.f, nullptr, &f); napi_set_named_property(env, exports, e.n, f); }
}
}  // namespace cw
