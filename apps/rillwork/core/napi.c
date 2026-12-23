/* Node-API module of the Millrace native core. The Node-API functions are looked up in the running program, so no import library is needed and
   the same source works in Node and in Electron on every system. */
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE
#endif
#include "core.h"
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#define EXPORT __declspec(dllexport)
#else
#include <dlfcn.h>
#define EXPORT __attribute__((visibility("default")))
#endif
#define VERSION "10" /* counts up whenever native.js and this file have to change together */
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_finalize)(napi_env, void *, void *);
enum { T_I8 = 0, T_U8 = 1, T_I16 = 3, T_I32 = 5, T_F64 = 8 }; /* napi_typedarray_type */

#define API(X)                                                                                                                                       \
  X(create_function, (napi_env, const char *, size_t, napi_callback, void *, napi_value *))                                                          \
  X(set_named_property, (napi_env, napi_value, const char *, napi_value))                                                                            \
  X(get_cb_info, (napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **))                                                      \
  X(get_typedarray_info, (napi_env, napi_value, int *, size_t *, void **, napi_value *, size_t *))                                                   \
  X(create_external, (napi_env, void *, napi_finalize, void *, napi_value *))                                                                        \
  X(get_value_external, (napi_env, napi_value, void **))                                                                                             \
  X(typeof, (napi_env, napi_value, int *))                                                                                                           \
  X(throw_error, (napi_env, const char *, const char *))                                                                                             \
  X(create_string_utf8, (napi_env, const char *, size_t, napi_value *))                                                                              \
  X(adjust_external_memory, (napi_env, int64_t, int64_t *))
#define DECL(name, args) static int(*p_##name) args;
API(DECL)
#undef DECL

static void *find(const char *name) {
#ifdef _WIN32
  static const char *const host[] = {0, "node.dll", "libnode.dll", "electron.exe", "node.exe"};
  for (int i = 0; i < 5; i++) {
    HMODULE m = GetModuleHandleA(host[i]);
    void *p = m ? (void *)GetProcAddress(m, name) : 0;
    if (p) return p;
  }
  return 0;
#else
  return dlsym(RTLD_DEFAULT, name);
#endif
}

extern const KernelSet kernels_base;
#if defined(__x86_64__) || defined(_M_X64)
extern const KernelSet kernels_avx2;
static int has_avx2(void) {
  uint32_t a, b, c, d;
#define CPUID(leaf, sub) __asm__ __volatile__("cpuid" : "=a"(a), "=b"(b), "=c"(c), "=d"(d) : "a"(leaf), "c"(sub))
  CPUID(0, 0);
  if (a < 7) return 0;
  CPUID(1, 0);
  const uint32_t need = (1u << 12) | (1u << 27) | (1u << 28); /* FMA, OSXSAVE, AVX */
  if ((c & need) != need) return 0;
  uint32_t lo, hi;
  __asm__ __volatile__("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
  if ((lo & 6) != 6) return 0; /* the system saves the wide registers */
  CPUID(7, 0);
  const uint32_t ext = (1u << 5) | (1u << 3) | (1u << 8); /* AVX2, BMI1, BMI2 */
  return (b & ext) == ext;
}
#endif
static const KernelSet *set;

static void drop(napi_env env, void *data, void *hint) {
  Obj *o = data;
  (void)hint;
  int64_t now;
  p_adjust_external_memory(env, -(int64_t)o->bytes, &now);
  o->drop(o);
}
static napi_value fail(napi_env env, const Kernel *k, const char *why) {
  char msg[200];
  size_t n = 0;
  for (const char *s = "millrace-core "; *s; s++) msg[n++] = *s;
  for (const char *s = k ? k->name : ""; *s && n < 100; s++) msg[n++] = *s;
  msg[n++] = ':';
  msg[n++] = ' ';
  for (const char *s = why; *s && n < 198; s++) msg[n++] = *s;
  msg[n] = 0;
  p_throw_error(env, 0, msg);
  return 0;
}
static size_t least(const Obj *o, char size) {
  switch (size) {
  case 'N': return (size_t)o->n;
  case 'F': return (size_t)o->nf;
  case 'I': return (size_t)o->nInt;
  case 'B': return (size_t)o->nb;
  case 'Z': return (size_t)o->nnz;
  case '3': return 3 * (size_t)o->n;
  case '6': return 6 * (size_t)o->n;
  case 'K': return 3 * (size_t)o->nInt;
  default: return 0;
  }
}
static napi_value call(napi_env env, napi_callback_info info) {
  napi_value v[74], none = 0;
  size_t argc = 74, i = 0;
  void *data = 0;
  Call c;
  if (p_get_cb_info(env, info, &argc, v, 0, &data)) return none;
  const Kernel *k = data;
  const char *s = k->sig;
  c.h = 0;
  c.made = 0;
  c.err = 0;
  c.q = 0;
  c.nq = 0;
  int64_t before = 0, now;
  if (*s != '-') {
    void *p = 0;
    if (argc < 1 || p_get_value_external(env, v[0], &p) || !p) return fail(env, k, "needs its object first");
    c.h = p;
    if (c.h->kind != (*s == 'P' ? 1 : *s == 'A' ? 2 : 3)) return fail(env, k, "got the wrong object");
    before = (int64_t)c.h->bytes;
    i = 1;
  }
  s++;
  for (int n = 0;; n++) {
    while (*s == ' ') s++;
    if (!*s) break;
    const char type = *s++, size = *s++;
    const int opt = *s == '?';
    s += opt;
    int ty = -1;
    size_t len = 0;
    void *p = 0;
    c.p[n] = 0;
    c.len[n] = 0;
    if (i >= argc || p_get_typedarray_info(env, v[i], &ty, &len, &p, 0, 0)) {
      if (!opt) return fail(env, k, "an array is missing");
      i++;
      continue;
    }
    i++;
    if (ty != (type == 'd' ? T_F64 : type == 'i' ? T_I32 : type == 'b' ? T_U8 : type == 's' ? T_I16 : T_I8)) return fail(env, k, "an array has the wrong type");
    if (c.h && len < least(c.h, size)) return fail(env, k, "an array is too short");
    c.p[n] = p;
    c.len[n] = len > 0x7fffffff ? 0x7fffffff : (int)len;
  }
  if (i < argc) {
    int ty;
    size_t len;
    void *p;
    if (!p_get_typedarray_info(env, v[i], &ty, &len, &p, 0, 0) && ty == T_F64) {
      c.q = p;
      c.nq = (int)len;
    }
  }
  k->fn(&c);
  if (c.err) return fail(env, k, c.err);
  if (c.made) {
    napi_value r;
    p_adjust_external_memory(env, (int64_t)c.made->bytes, &now);
    if (p_create_external(env, c.made, drop, 0, &r)) {
      c.made->drop(c.made);
      return fail(env, k, "could not hand over the object");
    }
    return r;
  }
  if (c.h && (int64_t)c.h->bytes != before) p_adjust_external_memory(env, (int64_t)c.h->bytes - before, &now);
  return none;
}
/* pool(q: [threads or -1 to ask, spin or -1, clock 0 to 2 or -1, -, fast cores, slow cores, speed of the slow ones, seconds a region costs]
   -> [threads, cores, serial seconds, seconds in regions, modelled seconds, regions]); the last four only with clock 2, see pool.c */
static napi_value pool(napi_env env, napi_callback_info info) {
  napi_value v[1];
  size_t argc = 1, len;
  int ty;
  double *q;
  if (p_get_cb_info(env, info, &argc, v, 0, 0) || argc < 1 || p_get_typedarray_info(env, v[0], &ty, &len, (void **)&q, 0, 0) || ty != T_F64 || len < 4)
    return fail(env, 0, "pool needs four numbers");
  if (q[0] >= 0) pool_set((int)q[0], (int)q[1]);
  if (q[2] >= 0) {
    pool_clock = (int)q[2];
    if (pool_clock == 2 && len >= 8) {
      pool_fast = q[4];
      pool_slow = q[5];
      pool_rate = q[6];
      pool_cost = q[7];
    }
    q[2] = pool_serial;
    q[3] = pool_wall;
    if (len >= 8) {
      q[4] = pool_modelled;
      q[5] = pool_regions;
    }
    pool_serial = pool_wall = pool_modelled = pool_regions = 0;
  }
  q[0] = pool_threads();
  q[1] = pool_max();
  return 0;
}
EXPORT int32_t node_api_module_get_api_version_v1(void) { return 8; }
EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) {
#define FIND(name, args)                                                                                                                             \
  if (!p_##name && !(*(void **)&p_##name = find("napi_" #name))) return exports;
  API(FIND)
#undef FIND
  if (!set) {
    set = &kernels_base;
#if defined(__x86_64__) || defined(_M_X64)
    const char *off = getenv("MILLRACE_BASELINE"); /* for tests */
    if (has_avx2() && !(off && *off == '1')) set = &kernels_avx2;
#endif
    /* stay loaded: the worker threads sleep inside this file even when the last user is gone */
#ifdef _WIN32
    HMODULE self;
    GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, (const char *)(void *)&napi_register_module_v1, &self);
#else
    Dl_info d;
    if (dladdr((void *)&napi_register_module_v1, &d) && d.dli_fname) dlopen(d.dli_fname, RTLD_NOW | RTLD_NODELETE);
#endif
  }
  napi_value f, s;
  for (int i = 0; i < set->count; i++)
    if (!p_create_function(env, set->k[i].name, (size_t)-1, call, (void *)&set->k[i], &f)) {
      p_set_named_property(env, exports, set->k[i].name, f);
      if (!p_create_string_utf8(env, set->k[i].arrays, (size_t)-1, &s)) p_set_named_property(env, f, "arrays", s);
      if (!p_create_string_utf8(env, set->k[i].numbers, (size_t)-1, &s)) p_set_named_property(env, f, "numbers", s);
    }
  if (!p_create_function(env, "pool", (size_t)-1, pool, 0, &f)) p_set_named_property(env, exports, "pool", f);
  if (!p_create_string_utf8(env, VERSION, (size_t)-1, &f)) p_set_named_property(env, exports, "version", f);
  if (!p_create_string_utf8(env, set->isa, (size_t)-1, &f)) p_set_named_property(env, exports, "isa", f);
  return exports;
}
