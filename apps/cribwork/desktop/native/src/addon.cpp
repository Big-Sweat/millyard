/* Cribwork native engine: what JS sees. js/la.js, js/quick.js and js/explicit.js are the only callers. */
#include <node_api.h>
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <limits>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include "iter.h"
#include "ldl.h"
#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#elif defined(__APPLE__)
#include <sys/sysctl.h>
#else
#include <unistd.h>
#endif
namespace cw {
napi_value newQuick(napi_env, napi_callback_info); napi_value newQuickAvx2(napi_env, napi_callback_info); napi_value newExplicit(napi_env, napi_callback_info);
void mgExports(napi_env, napi_value); /* mg_bind.cpp: the processor half of the graphics-card solver */
napi_value orderFn(napi_env, napi_callback_info); napi_value guessFn(napi_env, napi_callback_info); napi_value layoutFn(napi_env, napi_callback_info);  /* order.cpp */
void elemEntries(napi_env, napi_value);            /* elem.cpp */
namespace {
double machineMemory() {
#if defined(_WIN32)
  MEMORYSTATUSEX m; m.dwLength = sizeof m; return GlobalMemoryStatusEx(&m) ? (double)m.ullTotalPhys : 0;
#elif defined(__APPLE__)
  uint64_t v = 0; size_t n = sizeof v; return sysctlbyname("hw.memsize", &v, &n, nullptr, 0) ? 0 : (double)v;
#else
  return (double)sysconf(_SC_PHYS_PAGES) * (double)sysconf(_SC_PAGE_SIZE);
#endif
}
/* what JavaScript holds on to. The kind is written down by hand because run-time type information can be switched off by the build tools (it is on Windows) */
struct Obj { const int kind; explicit Obj(int k) : kind(k) {} virtual ~Obj() {} };
struct SymObj : Obj { enum { KIND = 1 }; SymObj() : Obj(KIND) {} std::shared_ptr<Symbolic> S; };
struct PatObj : Obj { enum { KIND = 2 }; PatObj() : Obj(KIND) {} Pattern P; };
struct LdlObj : Obj {
  enum { KIND = 3 }; LdlObj() : Obj(KIND) {}
  std::unique_ptr<Ldl> F; std::thread job; std::mutex mu; std::condition_variable cv; int state = 1; /* 0 running, 1 idle, -1 out of memory */
  void join() { if (job.joinable()) job.join(); }
  ~LdlObj() override { if (F) F->stop = 1; join(); }
};
struct Args {
  napi_env env; napi_value v[8]; size_t n = 8;
  Args(napi_env e, napi_callback_info i) : env(e) { napi_get_cb_info(e, i, &n, v, nullptr, nullptr); }
  double num(int i) const { double d = 0; napi_get_value_double(env, v[i], &d); return d; }
  template <class T> T *obj(int i) const { void *p = nullptr; napi_get_value_external(env, v[i], &p); Obj *o = static_cast<Obj *>(p); T *t = o && o->kind == T::KIND ? static_cast<T *>(o) : nullptr; if (!t) throw std::string("wrong or freed handle"); return t; }
  static void *raw(napi_env env, napi_value v, napi_typedarray_type want, size_t *len) {
    bool is = false; napi_is_typedarray(env, v, &is); if (!is) return nullptr;
    napi_typedarray_type t; void *p; size_t n; napi_get_typedarray_info(env, v, &t, &n, &p, nullptr, nullptr); if (t != want) throw std::string("wrong kind of array"); if (len) *len = n; return n ? p : nullptr;
  }
  double *f8(int i, size_t *len = nullptr) const { return static_cast<double *>(raw(env, v[i], napi_float64_array, len)); }
  double *f8n(int i, i64 need) const { size_t len = 0; double *p = f8(i, &len); if ((i64)len < need) throw std::string("array too short"); return p; }
  int *i4(int i, size_t *len = nullptr) const { return static_cast<int *>(raw(env, v[i], napi_int32_array, len)); }
  int *i4n(int i, i64 need) const { size_t len = 0; int *p = i4(i, &len); if ((i64)len < need) throw std::string("array too short"); return p; }
  std::vector<double *> list(int i, i64 need) const { uint32_t k = 0; napi_get_array_length(env, v[i], &k); std::vector<double *> o(k); for (uint32_t q = 0; q < k; q++) { napi_value e; napi_get_element(env, v[i], q, &e); size_t len = 0; o[q] = static_cast<double *>(raw(env, e, napi_float64_array, &len)); if ((i64)len < need) throw std::string("array too short"); } return o; }
};
napi_value num(napi_env e, double d) { napi_value v; napi_create_double(e, d, &v); return v; }
napi_value text(napi_env e, const char *s) { napi_value v; napi_create_string_utf8(e, s, NAPI_AUTO_LENGTH, &v); return v; }
napi_value give(napi_env e, Obj *o) { napi_value v; napi_create_external(e, o, [](napi_env, void *p, void *) { delete static_cast<Obj *>(p); }, nullptr, &v); return v; }
typedef napi_value (*Fn)(Args &);
template <Fn F> napi_value safe(napi_env env, napi_callback_info info) {
  try { Args a(env, info); return F(a); }
  catch (const std::string &s) { napi_throw_error(env, "ENATIVE", s.c_str()); }
  catch (const std::bad_alloc &) { napi_throw_error(env, "ENOMEM", "out of memory"); }
  catch (const std::exception &x) { napi_throw_error(env, "ENATIVE", x.what()); }
  return nullptr;
}

napi_value info(Args &a) {
  napi_value o; napi_create_object(a.env, &o); const Kern &k = kern();
  napi_set_named_property(a.env, o, "simd", text(a.env, k.name)); napi_set_named_property(a.env, o, "cores", num(a.env, physicalCores())); napi_set_named_property(a.env, o, "logical", num(a.env, logicalCores()));
  napi_set_named_property(a.env, o, "threads", num(a.env, threads())); napi_set_named_property(a.env, o, "memory", num(a.env, machineMemory())); napi_set_named_property(a.env, o, "rate", num(a.env, k.rate));
  return o;
}
napi_value threadsFn(Args &a) { if (a.n > 0) { napi_valuetype t; napi_typeof(a.env, a.v[0], &t); if (t == napi_number) setThreads((int)a.num(0)); } return num(a.env, threads()); }
napi_value simd(Args &a) { char b[16] = {0}; size_t n; if (a.n) napi_get_value_string_utf8(a.env, a.v[0], b, sizeof b, &n); useKern(b); return text(a.env, kern().name); }

napi_value symbolicFn(Args &a) {
  auto o = std::make_unique<SymObj>(); o->S = std::make_shared<Symbolic>(); Symbolic &S = *o->S;
  auto get = [&](const char *k) { napi_value v; napi_get_named_property(a.env, a.v[0], k, &v); return v; };
  auto ints = [&](const char *k, std::vector<int> &d) { size_t n = 0; int *p = static_cast<int *>(Args::raw(a.env, get(k), napi_int32_array, &n)); d.assign(p, p + n); };
  auto f = [&](const char *k) { double d = 0; napi_get_value_double(a.env, get(k), &d); return d; };
  S.n = (i64)f("n"); S.ns = (i64)f("ns"); S.ng = (i64)f("ng"); S.size = (i64)f("size"); S.maxW = (int)f("maxW"); S.maxB = (int)f("maxB");
  ints("fc", S.fc); ints("rows", S.rows); ints("perm", S.perm); ints("spar", S.spar); ints("gs", S.gs); ints("lp", S.lp); ints("li", S.li); ints("bpos", S.bpos); ints("inv", S.inv); ints("eqAt", S.eqAt); ints("snOf", S.snOf);
  std::vector<int> rp; ints("rp", rp); S.rp.assign(rp.begin(), rp.end());
  size_t n = 0; double *p = static_cast<double *>(Args::raw(a.env, get("px"), napi_float64_array, &n)); S.px.resize(n); for (size_t i = 0; i < n; i++) S.px[i] = (i64)p[i];
  p = static_cast<double *>(Args::raw(a.env, get("vw"), napi_float64_array, &n)); S.vw.resize(n); for (size_t i = 0; i < n; i++) S.vw[i] = (int)p[i];
  if ((i64)S.px.size() != S.ns + 1 || (i64)S.fc.size() != S.ns + 1 || (i64)S.perm.size() != S.n) throw std::string("symbolic data does not fit together");
  S.finish(); return give(a.env, o.release());
}
napi_value ldl(Args &a) { auto o = std::make_unique<LdlObj>(); o->F.reset(new Ldl(a.obj<SymObj>(0)->S, (int)a.num(1))); return give(a.env, o.release()); }
Ldl &live(Args &a) { LdlObj *o = a.obj<LdlObj>(0); if (!o->F) throw std::string("this factor was freed"); o->join(); return *o->F; }
napi_value ldlLoad(Args &a) { Ldl &F = live(a); const i64 n = F.S->n; const int *ptr = a.i4n(1, n + 1); const i64 z = ptr[n]; F.load(ptr, a.i4n(2, z), a.f8n(3, z), a.n > 4 && a.f8(4) ? a.f8n(4, z) : nullptr); return nullptr; }
napi_value ldlStart(Args &a) {
  live(a); LdlObj *o = a.obj<LdlObj>(0); const double tol = a.num(1), pert = a.num(2); o->state = 0; o->F->stop = 0; o->F->done = 0; threads();
  o->job = std::thread([o, tol, pert] { int r = 1; try { o->F->factor(tol, pert); } catch (...) { r = -1; } std::lock_guard<std::mutex> g(o->mu); o->state = r; o->cv.notify_all(); });
  return nullptr;
}
/* waits up to ms; the fraction done, 2 when finished, -1 out of memory */
napi_value ldlWait(Args &a) {
  LdlObj *o = a.obj<LdlObj>(0); int s; { std::unique_lock<std::mutex> g(o->mu); if (!o->state) o->cv.wait_for(g, std::chrono::milliseconds((int)a.num(1)), [&] { return o->state != 0; }); s = o->state; }
  if (!s) return num(a.env, o->F ? std::min(0.999, o->F->done.load()) : 0); o->join(); return num(a.env, s < 0 ? -1 : 2);
}
napi_value ldlCancel(Args &a) { LdlObj *o = a.obj<LdlObj>(0); if (o->F) o->F->stop = 1; o->join(); return nullptr; }
napi_value ldlFree(Args &a) { LdlObj *o = a.obj<LdlObj>(0); if (o->F) o->F->stop = 1; o->join(); o->F.reset(); return nullptr; }
napi_value ldlResult(Args &a) {
  Ldl &F = live(a); napi_value o, b, t; napi_create_object(a.env, &o); void *p; napi_create_arraybuffer(a.env, F.tiny.size() * 4, &p, &b); if (!F.tiny.empty()) std::memcpy(p, F.tiny.data(), F.tiny.size() * 4);
  napi_create_typedarray(a.env, napi_int32_array, F.tiny.size(), b, 0, &t); napi_set_named_property(a.env, o, "tiny", t); napi_set_named_property(a.env, o, "neg", num(a.env, (double)F.neg));
  napi_set_named_property(a.env, o, "minp", num(a.env, F.nan ? std::numeric_limits<double>::quiet_NaN() : F.minp)); napi_set_named_property(a.env, o, "redo", num(a.env, F.redo)); napi_set_named_property(a.env, o, "cancelled", num(a.env, F.cancelled));
  return o;
}
napi_value ldlSuspects(Args &a) { live(a).suspects(); return nullptr; }
napi_value ldlAgain(Args &a) { Ldl &F = live(a); const i64 n = F.S->n; const int *ptr = a.i4n(1, n + 1); size_t k = 0; int *t = a.i4(4, &k); F.again(ptr, a.i4n(2, ptr[n]), a.f8n(3, ptr[n]), std::vector<int>(t, t + k)); return nullptr; }
napi_value ldlSolve(Args &a) { Ldl &F = live(a); auto b = a.list(1, F.S->n), x = a.list(2, F.S->n); if (x.size() < b.size()) throw std::string("array too short"); F.solveMany(b.data(), x.data(), (i64)b.size()); return nullptr; }
napi_value ldlSolveZ(Args &a) { Ldl &F = live(a); const i64 n = F.S->n; F.solveZ(a.f8n(1, n), a.f8(2) ? a.f8n(2, n) : nullptr, a.f8n(3, n), a.f8n(4, n)); return nullptr; }

napi_value pattern(Args &a) { auto o = std::make_unique<PatObj>(); Pattern &P = o->P; P.n = (i64)a.num(0); const int *p = a.i4n(1, P.n + 1); P.ptr.assign(p, p + P.n + 1); const int *i = a.i4n(2, p[P.n]); P.idx.assign(i, i + p[P.n]); P.init(); return give(a.env, o.release()); }
napi_value mulFn(Args &a) { Pattern &P = a.obj<PatObj>(0)->P; double *x = a.f8n(2, P.n), *y = a.f8n(3, P.n); if (x == y) throw std::string("mul needs two different vectors"); P.mul(a.f8n(1, P.ptr[P.n]), x, y); return nullptr; }
/* cgStart(pattern, a, b, x0 | null, kind) -> how large the residual starts, or -1 when this matrix is not for us */
napi_value cgStart(Args &a) {
  Pattern &P = a.obj<PatObj>(0)->P; if (!P.cg) { P.cg = std::make_shared<Cg>(); P.cg->structure(P); } Cg &C = *P.cg; if (!C.ok) return num(a.env, -1);
  C.values(P, a.f8n(1, P.ptr[P.n])); const int kind = (int)a.num(4); C.precond(kind);
  /* arguments 5 to 7: node and direction of every equation and the node positions, when the caller knows them */
  if (kind == 0) { size_t dn = 0; const unsigned char *dir = a.n > 7 ? static_cast<const unsigned char *>(Args::raw(a.env, a.v[6], napi_uint8_array, &dn)) : nullptr; const bool geo = dir && (i64)dn >= P.n; if (C.agg.empty() || (geo && !C.geo && C.b == 3)) C.groups(geo ? a.i4n(5, P.n) : nullptr, dir, geo ? a.f8(7) : nullptr); C.coarsen(); } else C.coarse.reset();
  C.start(a.f8n(2, P.n), a.f8(3) ? a.f8n(3, P.n) : nullptr); return num(a.env, C.res);
}
napi_value cgRun(Args &a) { Pattern &P = a.obj<PatObj>(0)->P; if (!P.cg) throw std::string("no solve is open"); size_t m = 0; double *h = a.f8(3, &m); const i64 k = P.cg->run(std::min<i64>((i64)a.num(1), (i64)m), a.num(2), h); return num(a.env, P.cg->stuck ? -1 - (double)k : (double)k); }
napi_value cgAnswer(Args &a) { Pattern &P = a.obj<PatObj>(0)->P; if (!P.cg) throw std::string("no solve is open"); P.cg->answer(a.f8n(1, P.n)); if (a.n > 2) P.cg.reset(); return nullptr; }

napi_value dotFn(Args &a) { size_t n = 0; double *x = a.f8(0, &n); return num(a.env, vdot((i64)n, x, a.f8n(1, (i64)n))); }
napi_value mdotFn(Args &a) { size_t n = 0; double *w = a.f8(1, &n); auto v = a.list(0, (i64)n); mdot((i64)n, (i64)v.size(), v.data(), w, a.f8n(2, (i64)v.size())); return nullptr; }
napi_value maxpyFn(Args &a) { size_t n = 0; double *w = a.f8(3, &n); auto v = a.list(0, (i64)n); maxpy((i64)n, (i64)v.size(), v.data(), a.f8n(1, (i64)v.size()), a.num(2), w); return nullptr; }
napi_value combFn(Args &a) { auto x = a.list(2, 0); if (x.empty()) return nullptr; size_t n = 0; { napi_value e; napi_get_element(a.env, a.v[2], 0, &e); Args::raw(a.env, e, napi_float64_array, &n); } auto v = a.list(0, (i64)n); a.list(2, (i64)n); lincomb((i64)n, (i64)v.size(), (i64)x.size(), v.data(), a.f8n(1, (i64)(v.size() * x.size())), x.data()); return nullptr; }
napi_value quick(napi_env env, napi_callback_info i) {
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
  if (hasAvx2()) return newQuickAvx2(env, i);
#endif
  return newQuick(env, i);
}
}  // namespace
}  // namespace cw

NAPI_MODULE_INIT() {
  using namespace cw;
  const struct { const char *n; napi_callback f; } all[] = {
    {"info", safe<info>}, {"threads", safe<threadsFn>}, {"simd", safe<simd>}, {"symbolic", safe<symbolicFn>}, {"ldl", safe<ldl>}, {"ldlLoad", safe<ldlLoad>}, {"ldlStart", safe<ldlStart>}, {"ldlWait", safe<ldlWait>}, {"ldlCancel", safe<ldlCancel>},
    {"ldlFree", safe<ldlFree>}, {"ldlResult", safe<ldlResult>}, {"ldlSuspects", safe<ldlSuspects>}, {"ldlAgain", safe<ldlAgain>}, {"ldlSolve", safe<ldlSolve>}, {"ldlSolveZ", safe<ldlSolveZ>}, {"pattern", safe<pattern>}, {"mul", safe<mulFn>},
    {"cgStart", safe<cgStart>}, {"cgRun", safe<cgRun>}, {"cgAnswer", safe<cgAnswer>}, {"dot", safe<dotFn>}, {"mdot", safe<mdotFn>}, {"maxpy", safe<maxpyFn>}, {"comb", safe<combFn>}, {"quick", quick}, {"explicit", newExplicit}};
  { napi_value f; napi_create_function(env, "order", NAPI_AUTO_LENGTH, orderFn, nullptr, &f); napi_set_named_property(env, exports, "order", f); napi_create_function(env, "guess", NAPI_AUTO_LENGTH, guessFn, nullptr, &f); napi_set_named_property(env, exports, "guess", f); napi_create_function(env, "layout", NAPI_AUTO_LENGTH, layoutFn, nullptr, &f); napi_set_named_property(env, exports, "layout", f); elemEntries(env, exports); }
  for (const auto &e : all) { napi_value f; napi_create_function(env, e.n, NAPI_AUTO_LENGTH, e.f, nullptr, &f); napi_set_named_property(env, exports, e.n, f); }
  mgExports(env, exports);
  return exports;
}
