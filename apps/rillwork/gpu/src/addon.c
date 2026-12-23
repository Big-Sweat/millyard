/* Node-API side of the graphics solver. */
#include "gpu.h"
#include "napi.h"
#include "pool.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define ARGS(N) \
  napi_value v[N]; \
  size_t argc = N; \
  if (napi_get_cb_info(env, info, &argc, v, NULL, NULL) || argc < N) return fail(env, "wrong number of arguments")
static napi_value fail(napi_env env, const char *why) {
  napi_throw_error(env, NULL, why);
  return NULL;
}
static napi_value num(napi_env env, double x) {
  napi_value r;
  return napi_create_double(env, x, &r) ? NULL : r;
}
static void set_num(napi_env env, napi_value o, const char *k, double x) {
  napi_value r;
  if (!napi_create_double(env, x, &r)) napi_set_named_property(env, o, k, r);
}
static void set_text(napi_env env, napi_value o, const char *k, const char *x) {
  napi_value r;
  if (!napi_create_string_utf8(env, x, strlen(x), &r)) napi_set_named_property(env, o, k, r);
}
static void set_bool(napi_env env, napi_value o, const char *k, bool x) {
  napi_value r;
  if (!napi_get_boolean(env, x, &r)) napi_set_named_property(env, o, k, r);
}
static double get_num(napi_env env, napi_value o, const char *k, double def) {
  napi_value r;
  int t;
  double x = def;
  bool b;
  if (napi_get_named_property(env, o, k, &r) || napi_typeof(env, r, &t)) return def;
  if (t == napi_number) napi_get_value_double(env, r, &x);
  if (t == napi_boolean && !napi_get_value_bool(env, r, &b)) x = b;
  return x;
}
/* typed array of the wanted type and at least the wanted length, or NULL */
static void *array(napi_env env, napi_value a, int type, size_t least, size_t *len) {
  bool is = false;
  int t = -1;
  size_t n = 0, off;
  void *p = NULL;
  napi_value buf;
  if (napi_is_typedarray(env, a, &is) || !is || napi_get_typedarray_info(env, a, &t, &n, &p, &buf, &off) || t != type || n < least) return NULL;
  if (len) *len = n;
  return p;
}
/* list({cpu, nofp64, split, strict, apart, lib, threads}) -> [{id, name, vendor, driver, type, memory, fp64, units, unified, group}] or a string that says why not */
static napi_value list(napi_env env, napi_callback_info info) {
  ARGS(1);
  static char lib[1024];
  DevOptions o = {.cpu = (int)get_num(env, v[0], "cpu", 0), .nofp64 = (int)get_num(env, v[0], "nofp64", 0), .split = (int)get_num(env, v[0], "split", 0), .strict = (int)get_num(env, v[0], "strict", 0), .apart = (int)get_num(env, v[0], "apart", 0)};
  napi_value r;
  int t;
  size_t len = 0;
  if (!napi_get_named_property(env, v[0], "lib", &r) && !napi_typeof(env, r, &t) && t == napi_string && !napi_get_value_string_utf8(env, r, lib, sizeof lib, &len)) o.lib = lib;
  pool_start((int)get_num(env, v[0], "threads", 1));
  if (dev_list(&o) <= 0) return napi_create_string_utf8(env, mr_error, strlen(mr_error), &r) ? NULL : r;
  if (napi_create_array(env, &r)) return NULL;
  for (int i = 0; i < mr_devs; i++) {
    napi_value d;
    if (napi_create_object(env, &d)) return NULL;
    set_text(env, d, "id", mr_dev[i].key);
    set_text(env, d, "name", mr_dev[i].name);
    set_text(env, d, "vendor", mr_dev[i].vendor);
    set_text(env, d, "driver", mr_dev[i].driver);
    set_text(env, d, "type", mr_dev[i].gpu ? "gpu" : "cpu");
    set_num(env, d, "memory", (double)mr_dev[i].memory);
    set_num(env, d, "units", mr_dev[i].units);
    set_num(env, d, "group", (double)mr_dev[i].max_wg);
    set_bool(env, d, "fp64", mr_dev[i].fp64);
    set_bool(env, d, "unified", mr_dev[i].unified);
    napi_set_element(env, r, (uint32_t)i, d);
  }
  return r;
}
/* open(device number) -> '' when ready, otherwise what went wrong */
static napi_value open_device(napi_env env, napi_callback_info info) {
  ARGS(1);
  double i = -1;
  napi_get_value_double(env, v[0], &i);
  if (i < 0 || i >= mr_devs) return fail(env, "no such device");
  Dev *d = &mr_dev[(int)i];
  const char *s = dev_open(d) ? d->error : "";
  napi_value r;
  return napi_create_string_utf8(env, s, strlen(s), &r) ? NULL : r;
}
typedef struct {
  Sys *s;
  int n, nnz;
} Box;
static void box_gone(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  Box *b = data;
  sys_free(b->s);
  free(b);
}
static Box *box(napi_env env, napi_value a) {
  void *p = NULL;
  int t;
  return napi_typeof(env, a, &t) || t != napi_external || napi_get_value_external(env, a, &p) ? NULL : p;
}
/* system(device number, n, nnz) -> handle */
static napi_value create(napi_env env, napi_callback_info info) {
  ARGS(3);
  double i = -1, n = 0, z = 0;
  napi_get_value_double(env, v[0], &i);
  napi_get_value_double(env, v[1], &n);
  napi_get_value_double(env, v[2], &z);
  if (i < 0 || i >= mr_devs || mr_dev[(int)i].state != 1) return fail(env, "device is not open");
  if (!(n >= 64 && n < 2e8 && z > 0 && z < 1e9)) return fail(env, "size out of range");
  Box *b = calloc(1, sizeof *b);
  napi_value r;
  if (!b || !(b->s = sys_new(&mr_dev[(int)i], (int)n, (int)z))) {
    free(b);
    return fail(env, "not enough memory");
  }
  b->n = (int)n;
  b->nnz = (int)z;
  if (napi_create_external(env, b, box_gone, NULL, &r)) {
    box_gone(env, b, NULL);
    return NULL;
  }
  return r;
}
static napi_value release(napi_env env, napi_callback_info info) {
  ARGS(1);
  Box *b = box(env, v[0]);
  if (b) {
    sys_free(b->s);
    b->s = NULL;
  }
  return NULL;
}
static void stats(double *o, size_t n, const Stats *s) {
  const double f[] = {s->iterations, s->residual, s->upload, s->iterate, s->download, s->check, s->launches, s->build, s->rounds, s->next};
  for (size_t i = 0; i < n && i < sizeof f / sizeof *f; i++) o[i] = f[i];
}
/* hierarchy(handle, ia, ja, a, fine only, out) -> 0 or an error number */
static napi_value hierarchy(napi_env env, napi_callback_info info) {
  ARGS(6);
  Box *b = box(env, v[0]);
  if (!b || !b->s) return num(env, MR_STUCK);
  const int *ia = array(env, v[1], napi_int32_array, (size_t)b->n + 1, NULL), *ja = array(env, v[2], napi_int32_array, (size_t)b->nnz, NULL);
  const double *a = array(env, v[3], napi_float64_array, (size_t)b->nnz, NULL);
  size_t no = 0;
  bool fine = false;
  napi_get_value_bool(env, v[4], &fine);
  double *out = array(env, v[5], napi_float64_array, 0, &no);
  if (!ia || !ja || !a || !out) return fail(env, "wrong array");
  Stats st = {0};
  const int e = sys_hierarchy(b->s, ia, ja, a, fine, &st);
  stats(out, no, &st);
  return num(env, e);
}
/* solve(handle, ia, ja, a, d, x, b, tol, max, sym, out) -> 0 or an error number; x changes only when the answer is good */
static napi_value solve(napi_env env, napi_callback_info info) {
  ARGS(11);
  Box *b = box(env, v[0]);
  if (!b || !b->s) return num(env, MR_STUCK);
  const size_t n = (size_t)b->n, z = (size_t)b->nnz;
  const int *ia = array(env, v[1], napi_int32_array, n + 1, NULL), *ja = array(env, v[2], napi_int32_array, z, NULL);
  const double *a = array(env, v[3], napi_float64_array, z, NULL), *d = array(env, v[4], napi_float64_array, n, NULL);
  double *x = array(env, v[5], napi_float64_array, n, NULL);
  const double *rhs = array(env, v[6], napi_float64_array, n, NULL);
  double tol = 0, max = 0;
  bool sym = false;
  napi_get_value_double(env, v[7], &tol);
  napi_get_value_double(env, v[8], &max);
  napi_get_value_bool(env, v[9], &sym);
  size_t no = 0;
  double *out = array(env, v[10], napi_float64_array, 0, &no);
  if (!ia || !ja || !a || !d || !x || !rhs || !out) return fail(env, "wrong array");
  Stats st = {0};
  const int e = sys_solve(b->s, ia, ja, a, d, x, rhs, tol, (int)max, sym, &st);
  stats(out, no, &st);
  return num(env, e);
}
/* relax(handle, ia, ja, a, d, nc, x0, x1, x2, b0, b1, b2, tol, max, fresh, first, limits, out) -> 0 or an error number */
static napi_value relax(napi_env env, napi_callback_info info) {
  ARGS(18);
  Box *b = box(env, v[0]);
  if (!b || !b->s) return num(env, MR_STUCK);
  const size_t n = (size_t)b->n, z = (size_t)b->nnz;
  const int *ia = array(env, v[1], napi_int32_array, n + 1, NULL), *ja = array(env, v[2], napi_int32_array, z, NULL);
  const double *a = array(env, v[3], napi_float64_array, z, NULL), *d = array(env, v[4], napi_float64_array, n, NULL), *rhs[3] = {0};
  double *x[3] = {0}, nc = 0, tol = 0, max = 0, first = 0;
  bool fresh = true;
  size_t no = 0;
  const double *limits = array(env, v[16], napi_float64_array, 4, NULL);
  double *out = array(env, v[17], napi_float64_array, 0, &no);
  napi_get_value_double(env, v[5], &nc);
  napi_get_value_double(env, v[12], &tol);
  napi_get_value_double(env, v[13], &max);
  napi_get_value_bool(env, v[14], &fresh);
  napi_get_value_double(env, v[15], &first);
  if (!ia || !ja || !a || !d || !out || !(nc >= 1 && nc <= 3)) return fail(env, "wrong array");
  for (int c = 0; c < (int)nc; c++) {
    x[c] = array(env, v[6 + c], napi_float64_array, n, NULL);
    rhs[c] = array(env, v[9 + c], napi_float64_array, n, NULL);
    if (!x[c] || !rhs[c]) return fail(env, "wrong array");
  }
  Stats st = {0};
  const int e = sys_relax(b->s, ia, ja, a, d, (int)nc, x, rhs, tol, (int)max, fresh, (int)first, limits, &st);
  stats(out, no, &st);
  return num(env, e);
}
/* ---------- whole iterations ---------- */
static void flow_gone(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  Flow **f = data;
  flow_free(*f);
  free(f);
}
static Flow **flow_of(napi_env env, napi_value a) { return (Flow **)(void *)box(env, a); }
static void *member(napi_env env, napi_value o, const char *k, int type, size_t least) {
  napi_value r;
  return napi_get_named_property(env, o, k, &r) ? NULL : array(env, r, type, least, NULL);
}
/* flowNew(device number, {n, nInt, nf, model, two, ...arrays}, table or null, out) -> handle, or an error number */
static napi_value flow_make(napi_env env, napi_callback_info info) {
  ARGS(3);
  double i = -1;
  napi_get_value_double(env, v[0], &i);
  if (i < 0 || i >= mr_devs || mr_dev[(int)i].state != 1) return fail(env, "device is not open");
  FlowMesh m = {0};
  m.n = (int)get_num(env, v[1], "n", 0);
  m.nInt = (int)get_num(env, v[1], "nInt", 0);
  m.nf = (int)get_num(env, v[1], "nf", 0);
  m.nnz = 2 * m.nInt;
  m.model = (int)get_num(env, v[1], "model", 0);
  m.two = (int)get_num(env, v[1], "two", 0);
  m.vary = (int)get_num(env, v[1], "vary", 0);
  m.heat = (int)get_num(env, v[1], "heat", 0);
  m.comp = (int)get_num(env, v[1], "comp", 0);
  m.shock = (int)get_num(env, v[1], "shock", 0);
  if (m.n < 64 || m.nInt < 1 || m.nf <= m.nInt) return num(env, MR_STUCK);
  const size_t n = (size_t)m.n, nI = (size_t)m.nInt, nf = (size_t)m.nf;
  int bad = 0;
#define INTS(k, least) \
  if (!(m.k = member(env, v[1], #k, napi_int32_array, least))) bad = 1
#define REALS(k, least) \
  if (!(m.k = member(env, v[1], #k, napi_float64_array, least))) bad = 1
  INTS(owner, nf);
  INTS(neigh, nI);
  INTS(ia, n + 1);
  INTS(ja, 2 * nI);
  INTS(pO, nI);
  INTS(pN, nI);
  REALS(rPx, nf);
  REALS(rPy, nf);
  REALS(rPz, nf);
  REALS(rNx, nI);
  REALS(rNy, nI);
  REALS(rNz, nI);
  REALS(Sx, nf);
  REALS(Sy, nf);
  REALS(Sz, nf);
  REALS(Sm, nf);
  REALS(gD, nf);
  REALS(fw, nI);
  REALS(sk, 3 * nI);
  REALS(M, 6 * n);
  REALS(V, n);
  REALS(half, n);
  if (!(m.skf = member(env, v[1], "skf", napi_uint8_array, nI)) || !(m.kind = member(env, v[1], "kinds", napi_uint8_array, nf - nI))) bad = 1;
  if (m.model) {
    REALS(wd, n);
    if (m.model == 1) REALS(wth, n);
  }
  const double *table = m.model == 1 ? array(env, v[2], napi_float64_array, 132, NULL) : NULL;
  if (bad || (m.model == 1 && !table)) return fail(env, "wrong array");
  int e = 0;
  Flow **f = malloc(sizeof *f);
  if (!f) return num(env, MR_MEMORY);
  *f = flow_new(&mr_dev[(int)i], &m, table, &e);
  napi_value r;
  if (!*f || napi_create_external(env, f, flow_gone, NULL, &r)) {
    flow_free(*f);
    free(f);
    return num(env, e ? e : MR_MEMORY);
  }
  return r;
}
static napi_value flow_drop(napi_env env, napi_callback_info info) {
  ARGS(1);
  Flow **f = flow_of(env, v[0]);
  if (f) {
    flow_free(*f);
    *f = NULL;
  }
  return NULL;
}
static int arrays(napi_env env, napi_value list, double **out, int count, int needed) {
  for (int i = 0; i < count; i++) {
    napi_value r;
    if (napi_get_element(env, list, (uint32_t)i, &r)) return -1;
    out[i] = array(env, r, napi_float64_array, 0, NULL);
    if (!out[i] && i < needed) return -1;
  }
  return 0;
}
/* flowPut(handle, C, Q, [cells], [faces], [boundary]) and flowGet(handle, [cells], [faces], [boundary], [gradients]) -> 0 or an error number */
static napi_value flow_in(napi_env env, napi_callback_info info) {
  ARGS(6);
  Flow **f = flow_of(env, v[0]);
  double *c[FLOW_CELL + 1], *g[FLOW_FACE], *b[FLOW_BND];
  const double *C = array(env, v[1], napi_float64_array, 44, NULL), *Q = array(env, v[2], napi_float64_array, 0, NULL);
  if (!f || !*f) return num(env, MR_STUCK);
  if (!C || !Q || arrays(env, v[3], c, FLOW_CELL + 1, FLOW_CELL) || arrays(env, v[4], g, FLOW_FACE, FLOW_FACE) || arrays(env, v[5], b, FLOW_BND, 10)) return fail(env, "wrong array");
  return num(env, flow_put(*f, C, Q, (const double *const *)c, (const double *const *)g, (const double *const *)b));
}
static napi_value flow_out(napi_env env, napi_callback_info info) {
  ARGS(5);
  Flow **f = flow_of(env, v[0]);
  double *c[FLOW_CELL], *g[FLOW_FACE], *b[FLOW_BND], *d[4];
  if (!f || !*f) return num(env, MR_STUCK);
  if (arrays(env, v[1], c, FLOW_CELL, FLOW_CELL) || arrays(env, v[2], g, FLOW_FACE, FLOW_FACE) || arrays(env, v[3], b, FLOW_BND, 10) || arrays(env, v[4], d, 4, 0)) return fail(env, "wrong array");
  return num(env, flow_get(*f, c, g, b, d));
}
/* flowStep(handle, refresh, tolerance, out) -> 0 or an error number */
static napi_value flow_once(napi_env env, napi_callback_info info) {
  ARGS(4);
  Flow **f = flow_of(env, v[0]);
  bool refresh = false;
  double tol = 0.05, *out = array(env, v[3], napi_float64_array, FLOW_OUT, NULL);
  if (!f || !*f) return num(env, MR_STUCK);
  if (!out) return fail(env, "wrong array");
  napi_get_value_bool(env, v[1], &refresh);
  napi_get_value_double(env, v[2], &tol);
  return num(env, flow_step(*f, refresh, tol, out));
}
/* flowHeatPut(handle, X, [T, density, viscosity, volume over diagonal], [the first three on the boundary, conductivity, heat flux, what is given], slope of T or null) and
   flowHeatGet(handle, [the same four], [boundary], slope or null, density on faces) -> 0 or an error number */
static napi_value heat_in(napi_env env, napi_callback_info info) {
  ARGS(5);
  Flow **f = flow_of(env, v[0]);
  double *c[4], *b[6];
  const double *X = array(env, v[1], napi_float64_array, 0, NULL), *G = array(env, v[4], napi_float64_array, 0, NULL);
  if (!f || !*f) return num(env, MR_STUCK);
  if (!X || arrays(env, v[2], c, 4, 4) || arrays(env, v[3], b, 6, 6)) return fail(env, "wrong array");
  return num(env, flow_heat_put(*f, X, (const double *const *)c, (const double *const *)b, G));
}
static napi_value heat_out(napi_env env, napi_callback_info info) {
  ARGS(5);
  Flow **f = flow_of(env, v[0]);
  double *c[4], *b[6], *G = array(env, v[3], napi_float64_array, 0, NULL), *rf = array(env, v[4], napi_float64_array, 0, NULL);
  if (!f || !*f) return num(env, MR_STUCK);
  if (!rf || arrays(env, v[1], c, 4, 4) || arrays(env, v[2], b, 6, 6)) return fail(env, "wrong array");
  return num(env, flow_heat_get(*f, c, b, G, rf));
}
static napi_value flow_size(napi_env env, napi_callback_info info) {
  ARGS(1);
  Flow **f = flow_of(env, v[0]);
  return num(env, f && *f ? flow_bytes(*f) : 0);
}
/* flowWalls(handle, [pressure, u, v, w in the cell, ub, vb, wb, viscosity]) -> 0 or an error number; one value for each boundary face */
static napi_value flow_edge(napi_env env, napi_callback_info info) {
  ARGS(2);
  Flow **f = flow_of(env, v[0]);
  double *b[8];
  if (!f || !*f) return num(env, MR_STUCK);
  if (arrays(env, v[1], b, 8, 8)) return fail(env, "wrong array");
  return num(env, flow_walls(*f, b));
}
static napi_value flow_look(napi_env env, napi_callback_info info) {
  ARGS(4);
  Flow **f = flow_of(env, v[0]);
  double id = -1, wide = 0, *out = array(env, v[3], napi_float64_array, 0, NULL);
  napi_get_value_double(env, v[1], &id);
  napi_get_value_double(env, v[2], &wide);
  return num(env, f && *f && out ? flow_peek(*f, (int)id, (int)wide, out) : MR_STUCK);
}
static napi_value why(napi_env env, napi_callback_info info) {
  ARGS(1);
  double c = 0;
  napi_value r;
  napi_get_value_double(env, v[0], &c);
  const char *s = cl_name((int)c);
  return napi_create_string_utf8(env, s, strlen(s), &r) ? NULL : r;
}
MR_EXPORT int32_t node_api_module_get_api_version_v1(void) { return 8; }
MR_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  if (napi_load()) return exports;
  static const struct {
    const char *name;
    napi_callback fn;
  } all[] = {{"list", list}, {"open", open_device}, {"system", create}, {"release", release}, {"hierarchy", hierarchy}, {"solve", solve}, {"relax", relax}, {"why", why}, {"flowNew", flow_make}, {"flowDrop", flow_drop}, {"flowPut", flow_in}, {"flowGet", flow_out}, {"flowStep", flow_once}, {"flowWalls", flow_edge}, {"flowHeatPut", heat_in}, {"flowHeatGet", heat_out}, {"flowBytes", flow_size}, {"flowPeek", flow_look}};
  for (size_t i = 0; i < sizeof all / sizeof *all; i++) {
    napi_value f;
    if (!napi_create_function(env, all[i].name, strlen(all[i].name), all[i].fn, NULL, &f)) napi_set_named_property(env, exports, all[i].name, f);
  }
  return exports;
}
