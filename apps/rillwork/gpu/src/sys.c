/* One linear system on one device: hierarchy, buffers, the prepared lists of kernel launches, and the solves. */
#include "gpu.h"
#include "pool.h"
#include <float.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define WG 128        /* rows in a block, work-items in a group; less where a device allows less */
#define GROUPS 1024   /* most partial sums of the plain sums */
#define SCALARS 128
#define TAIL 4096     /* levels with at most this many rows are done by one work-group */
#define SECOND 20000  /* the second coarse level gets two steps as well when it has this many rows */
#define PIECE 4096    /* rows per piece of work on the CPU */
#define MAXCALLS 640
#define KEPT 12       /* most directions of the conjugate residual method */
typedef struct {
  cl_kernel k;
  size_t g, l;
} Call;
typedef struct {
  Call c[MAXCALLS];
  int n;
} List;
enum {
  B_SP, B_COL, B_MAP, B_GP, B_GI, B_AGG, B_CP, B_PERM, B_LV, /* structure */
  B_VAL, B_S, B_DI,                                          /* values */
  B_B, B_X, B_T, B_Q, B_V, B_Y, B_Y2, B_P, B_E,              /* vectors: X and T serve the small levels, V holds the first of two sweeps */
  B_Z, B_ZQ, B_VB, B_VX, B_VY,                               /* conjugate residuals; sweeps for several components */
  B_S0, B_PART, B_AU, B_SU, B_RU, B_OUT, B_COUNT
};
enum { P_CG, P_CR, P_CT, P_CX, P_V1, P_V2, P_V4, P_COUNT }; /* CT: conjugate residuals for what the flow carries (temperature), CX: the same for many digits */
typedef struct {
  List setup, start, iter, finish;
  int made, kept;
} Plan;
struct Sys {
  Dev *d;
  int n, nnz, closed, err, ready, fine_only, on_device, kept, expect[P_COUNT];
  Hier h;
  cl_mem m[B_COUNT], pin;
  size_t size[B_COUNT], bytes, pin_size;
  char *host; /* pinned memory for transfers; NULL when the memory is shared */
  Plan *plan[P_COUNT];
  double *keep, sa;
};
size_t sys_bytes(const Sys *s) { return s->bytes; }
static void list_clear(List *l) {
  for (int i = 0; i < l->n; i++)
    if (l->c[i].k) clReleaseKernel(l->c[i].k);
  l->n = 0;
}
static void plans_clear(Sys *s) {
  for (int i = 0; i < P_COUNT; i++)
    if (s->plan[i]) {
      list_clear(&s->plan[i]->setup);
      list_clear(&s->plan[i]->start);
      list_clear(&s->plan[i]->iter);
      list_clear(&s->plan[i]->finish);
      free(s->plan[i]);
      s->plan[i] = NULL;
    }
}
static int buffer(Sys *s, int id, size_t bytes, cl_bitfield flags) {
  if (s->err) return s->err;
  if (bytes < 64) bytes = 64;
  if (s->m[id] && s->size[id] >= bytes) return 0;
  plans_clear(s); /* their arguments may point at the old buffer */
  if (s->m[id]) {
    clReleaseMemObject(s->m[id]);
    s->m[id] = NULL;
    s->bytes -= s->size[id];
    s->d->used -= s->size[id];
    s->size[id] = 0;
  }
  if (bytes > s->d->max_alloc || s->d->used + bytes > s->d->memory / 10 * 9) return s->err = CL_MEM_OBJECT_ALLOCATION_FAILURE;
  int e = 0;
  s->m[id] = clCreateBuffer(s->d->ctx, CL_MEM_READ_WRITE | flags, bytes, NULL, &e);
  if (e || !s->m[id]) {
    s->m[id] = NULL;
    return s->err = e ? e : CL_MEM_OBJECT_ALLOCATION_FAILURE;
  }
  s->size[id] = bytes;
  s->bytes += bytes;
  s->d->used += bytes;
  return 0;
}
/* a kernel with its arguments: b buffer number, i 32-bit integer, f float, v four floats, l bytes of local memory per work-item (plus one) */
static cl_kernel prepare(Sys *s, cl_program prog, const char *name, size_t want, size_t *local, const char *sig, ...) {
  int e = s->err;
  *local = 1;
  if (e) return NULL;
  cl_kernel k = clCreateKernel(prog, name, &e);
  if (e || !k) {
    s->err = e ? e : CL_OUT_OF_HOST_MEMORY;
    return NULL;
  }
  size_t most = 0;
  if (clGetKernelWorkGroupInfo(k, s->d->id, CL_KERNEL_WORK_GROUP_SIZE, sizeof most, &most, NULL) || !most) most = 1;
  if (most > s->d->max_wg) most = s->d->max_wg;
  while (want > most) want /= 2;
  *local = want ? want : 1;
  static const float zero[4] = {0, 0, 0, 0};
  va_list ap;
  va_start(ap, sig);
  for (cl_uint a = 0; sig[a] && !e; a++) {
    if (sig[a] == 'b') e = clSetKernelArg(k, a, sizeof(cl_mem), &s->m[va_arg(ap, int)]);
    else if (sig[a] == 'i') {
      const cl_uint v = va_arg(ap, cl_uint);
      e = clSetKernelArg(k, a, sizeof v, &v);
    } else if (sig[a] == 'f') {
      const float v = (float)va_arg(ap, double);
      e = clSetKernelArg(k, a, sizeof v, &v);
    } else if (sig[a] == 'v') e = clSetKernelArg(k, a, sizeof zero, zero);
    else e = clSetKernelArg(k, a, (size_t)va_arg(ap, int) * (*local + 1), NULL);
  }
  va_end(ap);
  if (e) {
    clReleaseKernel(k);
    s->err = e;
    return NULL;
  }
  return k;
}
static cl_kernel push(Sys *s, List *l, cl_kernel k, size_t n, size_t local) {
  if (!k) return NULL;
  if (l->n >= MAXCALLS) {
    clReleaseKernel(k);
    s->err = CL_OUT_OF_HOST_MEMORY;
    return NULL;
  }
  l->c[l->n++] = (Call){k, (n + local - 1) / local * local, local};
  return k;
}
#define EACH(list, name, n, ...) \
  do { \
    size_t lo_; \
    cl_kernel k_ = prepare(s, s->d->prog, name, WG, &lo_, __VA_ARGS__); \
    push(s, list, k_, (size_t)(n), lo_); \
  } while (0)
static size_t local_of(Sys *s, cl_program prog, const char *name) {
  int e = 0;
  size_t most = 0, w = WG;
  cl_kernel k = clCreateKernel(prog, name, &e);
  if (!k) {
    if (!s->err) s->err = e ? e : CL_OUT_OF_HOST_MEMORY;
    return 1;
  }
  if (clGetKernelWorkGroupInfo(k, s->d->id, CL_KERNEL_WORK_GROUP_SIZE, sizeof most, &most, NULL) || !most) most = 1;
  clReleaseKernel(k);
  if (most > s->d->max_wg) most = s->d->max_wg;
  while (w > most) w /= 2;
  return w ? w : 1;
}
/* kernels that also form sums take local * K rows per group */
static cl_uint repeat(int n, size_t wg) { return (cl_uint)(((size_t)n + wg * GROUPS - 1) / (wg * GROUPS)); }
static cl_uint groups(int n, size_t wg, cl_uint K) { return (cl_uint)(((size_t)n + wg * K - 1) / (wg * K)); }
static void scalar(Sys *s, List *list, int op, cl_uint slot, cl_uint ng) {
  size_t lo;
  cl_kernel k = prepare(s, s->d->prog, "k_scalar", WG, &lo, "bbliii", B_PART, B_S0, 16, ng, (cl_uint)op, slot);
  push(s, list, k, lo, lo);
}
static void multiply(Sys *s, List *list, int l, int v, int mode, int sym, int op, cl_uint slot) {
  const Hier *h = &s->h;
  const size_t wg = local_of(s, s->d->prog, "k_mul");
  const cl_uint K = repeat(h->n[l], wg), ng = groups(h->n[l], wg, K);
  size_t lo;
  cl_kernel k = prepare(s, s->d->prog, "k_mul", WG, &lo, "bbbbbbbbliiiii", B_SP, B_COL, B_VAL, B_S, v, B_Q, B_B, B_PART, 16, (cl_uint)h->r0[l], (cl_uint)h->n[l], K,
                        (cl_uint)mode, (cl_uint)sym);
  push(s, list, k, (size_t)ng * lo, lo);
  scalar(s, list, op, slot, ng);
}
static int first_tail(const Hier *h) {
  int t = 1;
  while (t < h->levels - 1 && h->n[t] > TAIL) t++;
  return t;
}
/* the launches of one cycle from level l down and back; the result goes to buffer out */
static void cycle(Sys *s, List *list, int l, int out, int kind) {
  const Hier *h = &s->h;
  const int sym = kind == P_CG;
  /* Two damped sweeps suit diffusion, and with it pressure. What the flow carries has to travel from cell to cell undamped, and needs four: the temperature of a
     laminar foil at Mach 0.8 stood still at 14% of its residual with two damped ones and reached 1e-5 after 29 steps with these. A Mach 2 start still stands
     still at 1% with the few directions that are kept there; eight sweeps bring it to 1e-5 as well (CX, for the comparison with the processor). */
  const double soft = kind == P_CT || kind == P_CX ? 1.0 : 0.8;
  if (l >= first_tail(h)) {
    size_t lo;
    cl_kernel k = prepare(s, s->d->prog, "k_tail", 2 * WG, &lo, "bbbbbbbbbbbbliiii", B_LV, B_SP, B_COL, B_VAL, B_S, B_DI, B_AGG, B_CP, B_B, B_X, B_T, out, 16,
                          (cl_uint)l, (cl_uint)(h->levels - l), (cl_uint)s->closed, (cl_uint)sym);
    push(s, list, k, lo, lo);
    return;
  }
  const cl_uint r0 = (cl_uint)h->r0[l], n = (cl_uint)h->n[l], c0 = (cl_uint)h->r0[l + 1], cn = (cl_uint)h->n[l + 1], at = 16u + 4u * (cl_uint)(l + 1);
  cl_uint w = at;
  EACH(list, "k_down", cn, "bbii", B_CP, B_B, c0, cn);
  cycle(s, list, l + 1, B_Y, kind);
  multiply(s, list, l + 1, B_Y, 1, sym, 3, at);
  if (l == 0 || (l == 1 && h->n[l + 1] >= SECOND)) {
    EACH(list, "k_left", cn, "bbbiii", B_Q, B_B, B_S0, c0, cn, at);
    cycle(s, list, l + 1, B_Y2, kind);
    multiply(s, list, l + 1, B_Y2, 2, sym, 4, at);
    EACH(list, "k_both", cn, "bbbiii", B_Y, B_Y2, B_S0, c0, cn, at);
    w = 0;
  }
  EACH(list, "k_up", n, "bbbbbbbbbbliiiff", B_SP, B_COL, B_VAL, B_S, B_DI, B_AGG, B_B, B_Y, B_V, B_S0, 4, r0, n, w, soft, soft);
  for (int q = kind == P_CX ? 3 : kind == P_CT; q > 0; q--) {
    EACH(list, "k_sweep", n, "bbbbbbbbliiff", B_SP, B_COL, B_VAL, B_S, B_DI, B_B, B_V, B_Y2, 4, r0, n, soft, soft);
    EACH(list, "k_sweep", n, "bbbbbbbbliiff", B_SP, B_COL, B_VAL, B_S, B_DI, B_B, B_Y2, B_V, 4, r0, n, soft, soft);
  }
  if (l || !sym) EACH(list, "k_sweep", n, "bbbbbbbbliiff", B_SP, B_COL, B_VAL, B_S, B_DI, B_B, B_V, out, 4, r0, n, soft, soft);
  else {
    size_t lo;
    cl_kernel k = prepare(s, s->d->prog, "k_sweep0", WG, &lo, "bbbbbbbbbblli", B_SP, B_COL, B_VAL, B_S, B_DI, B_B, B_V, out, B_Q, B_PART, 4, 16, n);
    push(s, list, k, n, lo);
    scalar(s, list, 0, 0, groups(h->n[0], lo, 1));
  }
}
static void plan_values(Sys *s, List *list, int levels) {
  const Hier *h = &s->h;
  EACH(list, "k_fill", h->e0[1], "bbbi", B_MAP, B_AU, B_VAL, (cl_uint)h->e0[1]);
  for (int l = 0; l < levels; l++) {
    const cl_uint e = (cl_uint)(h->e0[l + 1] - h->e0[l]);
    if (l && e) EACH(list, "k_coarse", e, "bbbiii", B_GP, B_GI, B_VAL, (cl_uint)h->e0[l], e, (cl_uint)h->e0[1]);
    EACH(list, "k_diag", h->n[l], "bbbbbbbiii", B_SP, B_VAL, B_S, B_DI, B_CP, B_PERM, B_SU, (cl_uint)h->r0[l], (cl_uint)h->n[l], (cl_uint)(l == 0));
  }
}
static Plan *plan(Sys *s, int kind) {
  const Hier *h = &s->h;
  const int n = h->n[0];
  const cl_uint N = (cl_uint)n;
  if (s->plan[kind]) return s->plan[kind];
  size_t part = GROUPS * 16 * 3, one = ((size_t)n / 1 + 1) * 16; /* sums of the block sweeps: one per group */
  if (kind == P_CG) part = fmax((double)part, (double)(((size_t)n / local_of(s, s->d->prog, "k_sweep0") + 1) * 16));
  else if (kind >= P_V1) {
    if (dev_vec(s->d, kind - P_V1)) {
      s->err = CL_BUILD_PROGRAM_FAILURE;
      return NULL;
    }
    part = fmax((double)part, (double)(((size_t)n / local_of(s, s->d->vec[kind - P_V1], "v_sweep") + 1) * 16));
  }
  if (part > one && one > GROUPS * 48) part = one;
  buffer(s, B_PART, part, 0);
  if (kind == P_CG) {
    buffer(s, B_P, (size_t)n * 8, 0);
    buffer(s, B_E, (size_t)n * 8, 0);
  } else if (kind < P_V1) {
    buffer(s, B_P, 64, 0);
    buffer(s, B_E, (size_t)n * 8, 0);
    buffer(s, B_Z, (size_t)n * 8 * (size_t)s->kept, 0);
    buffer(s, B_ZQ, (size_t)n * 4 * (size_t)s->kept, 0);
  } else {
    const size_t w = (size_t)n * 4 * (size_t)(1 << (kind - P_V1));
    buffer(s, B_VB, w, 0);
    buffer(s, B_VX, w, 0);
    buffer(s, B_VY, w, 0);
  }
  if (s->err) return NULL;
  Plan *p = s->plan[kind] = calloc(1, sizeof *p);
  if (!p) {
    s->err = CL_OUT_OF_HOST_MEMORY;
    return NULL;
  }
  if (kind < P_V1) {
    const int sym = kind == P_CG, dir = sym ? B_P : B_Z, prod = sym ? B_Q : B_ZQ;
    plan_values(s, &p->setup, h->levels);
    EACH(&p->start, "k_begin", n, "bbbbbbbif", B_PERM, B_RU, B_B, B_Q, sym ? B_P : B_V, B_E, B_S0, N, 1.0);
    List *list = &p->iter;
    cycle(s, list, 0, B_Y, kind);
    size_t lo;
    if (sym) {
      EACH(list, "k_dir", n, "bbbi", B_Y, B_P, B_S0, N);
      multiply(s, list, 0, B_P, 0, 1, 1, 0);
    } else {
      const size_t wg = local_of(s, s->d->prog, "k_gmul"), wo = local_of(s, s->d->prog, "k_gorth");
      const cl_uint K = repeat(n, wg), ng = groups(n, wg, K), Ko = repeat(n, wo), no = groups(n, wo, Ko);
      p->kept = list->n; /* from here on the launches name a direction */
      cl_kernel k = prepare(s, s->d->prog, "k_gmul", WG, &lo, "bbbbbbbbliiii", B_SP, B_COL, B_VAL, B_S, B_Y, B_Z, B_ZQ, B_PART, 16, N, K, 0u, 0u);
      push(s, list, k, (size_t)ng * lo, lo);
      k = prepare(s, s->d->prog, "k_gfactor", WG, &lo, "bbliii", B_PART, B_S0, 16, ng, 0u, 0u);
      push(s, list, k, lo, lo);
      k = prepare(s, s->d->prog, "k_gorth", WG, &lo, "bbbbbliiii", B_Z, B_ZQ, B_B, B_S0, B_PART, 16, N, Ko, 0u, 0u);
      push(s, list, k, (size_t)no * lo, lo);
      scalar(s, list, 5, 0, no);
    }
    const size_t wg = local_of(s, s->d->prog, "k_step");
    const cl_uint K = repeat(n, wg), ng = groups(n, wg, K);
    cl_kernel k = prepare(s, s->d->prog, "k_step", WG, &lo, "bbbbbbliii", dir, prod, B_E, B_B, B_S0, B_PART, 16, N, K, 0u);
    push(s, list, k, (size_t)ng * lo, lo);
    scalar(s, list, 2, 0, ng);
    EACH(&p->finish, "k_end", n, "bbbi", B_PERM, B_E, B_OUT, N);
  } else {
    const cl_program v = s->d->vec[kind - P_V1];
    const int bytes = 4 << (kind - P_V1);
    size_t lo;
    cl_kernel k;
    plan_values(s, &p->setup, 1);
    k = prepare(s, v, "v_begin", WG, &lo, "bbbbiiv", B_PERM, B_RU, B_VB, B_VX, N, 1u);
    push(s, &p->start, k, (size_t)n, lo);
    for (int i = 0; i < 2; i++) {
      k = prepare(s, v, "v_sweep", WG, &lo, "bbbbbbbbblli", B_SP, B_COL, B_VAL, B_S, B_DI, B_VB, i ? B_VY : B_VX, i ? B_VX : B_VY, B_PART, bytes, 16, N);
      push(s, &p->iter, k, (size_t)n, lo);
    }
    const cl_uint ng = groups(n, lo, 1);
    k = prepare(s, v, "v_total", WG, &lo, "bbli", B_PART, B_S0, 16, ng);
    push(s, &p->iter, k, lo, lo);
    for (int i = 0; i < 2; i++) {
      k = prepare(s, v, "v_end", WG, &lo, "bbbii", B_PERM, i ? B_VY : B_VX, B_OUT, N, 1u);
      push(s, &p->finish, k, (size_t)n, lo);
    }
  }
  p->made = !s->err;
  return s->err ? NULL : p;
}
static int launch(Sys *s, const Call *c) {
  if (!s->err) s->err = clEnqueueNDRangeKernel(s->d->q, c->k, 1, NULL, &c->g, &c->l, 0, NULL, NULL);
  return s->err;
}
static int run(Sys *s, const List *l) {
  for (int i = 0; i < l->n && !s->err; i++) launch(s, &l->c[i]);
  return s->err;
}
static void arg(Sys *s, cl_kernel k, cl_uint i, size_t bytes, const void *p) {
  if (!s->err) s->err = clSetKernelArg(k, i, bytes, p);
}
static int put(Sys *s, int id, const void *p, size_t bytes, cl_bool wait) {
  if (!s->err && bytes) s->err = clEnqueueWriteBuffer(s->d->q, s->m[id], wait, 0, bytes, p, 0, NULL, NULL);
  return s->err;
}
Sys *sys_new(Dev *d, int n, int nnz) {
  Sys *s = calloc(1, sizeof *s);
  if (!s) return NULL;
  s->d = d;
  s->n = n;
  s->nnz = nnz;
  s->kept = KEPT;
  const cl_bitfield where = d->unified ? CL_MEM_ALLOC_HOST_PTR : 0;
  const size_t N = (size_t)n, Z = (size_t)nnz;
  buffer(s, B_AU, Z * 4, where);
  buffer(s, B_SU, N * 4, where);
  buffer(s, B_RU, N * 4, where);
  buffer(s, B_OUT, N * 8, where);
  buffer(s, B_S0, SCALARS * 4, 0);
  return s;
}
/* room for nc right-hand sides, and for the transfers of a card with its own memory */
static void room(Sys *s, int nc) {
  const cl_bitfield where = s->d->unified ? CL_MEM_ALLOC_HOST_PTR : 0;
  const size_t N = (size_t)s->n, Z = (size_t)s->nnz, all = Z * 4 + N * 4 + N * 4 * (size_t)nc + N * 4 * (size_t)(nc < 2 ? 2 : nc);
  buffer(s, B_RU, N * 4 * (size_t)nc, where);
  buffer(s, B_OUT, N * 4 * (size_t)(nc < 2 ? 2 : nc), where);
  if (!s->keep && !(s->keep = malloc(N * sizeof(double) * 3))) s->err = CL_OUT_OF_HOST_MEMORY;
  if (s->err || s->d->unified || s->pin_size >= all) return;
  if (s->pin) {
    clFinish(s->d->q);
    if (s->host) clEnqueueUnmapMemObject(s->d->q, s->pin, s->host, 0, NULL, NULL);
    clFinish(s->d->q);
    clReleaseMemObject(s->pin);
    s->pin = NULL;
    s->host = NULL;
    s->pin_size = 0;
  }
  int e = 0;
  s->pin = clCreateBuffer(s->d->ctx, CL_MEM_READ_WRITE | CL_MEM_ALLOC_HOST_PTR, all, NULL, &e); /* memory the card can read by itself */
  if (!e && s->pin) s->host = clEnqueueMapBuffer(s->d->q, s->pin, CL_TRUE, CL_MAP_READ | CL_MAP_WRITE, 0, all, 0, NULL, NULL, &e);
  if (e || !s->host) s->err = e ? e : CL_OUT_OF_HOST_MEMORY;
  else s->pin_size = all;
}
void sys_free(Sys *s) {
  if (!s) return;
  if (s->d->q) clFinish(s->d->q);
  plans_clear(s);
  if (s->host) clEnqueueUnmapMemObject(s->d->q, s->pin, s->host, 0, NULL, NULL);
  if (s->pin) {
    clFinish(s->d->q);
    clReleaseMemObject(s->pin);
  }
  for (int i = 0; i < B_COUNT; i++)
    if (s->m[i]) clReleaseMemObject(s->m[i]);
  s->d->used -= s->bytes;
  hier_free(&s->h);
  free(s->keep);
  free(s);
}
static int levels_up(Sys *s, const int *ia, const int *ja, const double *a, int fine_only, const int *place_of, Stats *st) {
  const double t0 = now_ms();
  if (s->err) return s->err;
  s->ready = s->on_device = 0;
  s->fine_only = fine_only;
  memset(s->expect, 0, sizeof s->expect);
  plans_clear(s);
  hier_free(&s->h);
  if (hier_build(&s->h, s->n, ia, ja, a)) return s->err = CL_OUT_OF_HOST_MEMORY;
  Hier *h = &s->h;
  if (h->levels < 2) return s->err = MR_STUCK;
  if (place_of) /* the caller's values are not stored row by row: where each one is */
    for (int i = 0; i < h->e0[1]; i++)
      if (h->map[i] >= 0) h->map[i] = place_of[h->map[i]];
  if (fine_only) { /* only the order of the rows is wanted */
    h->levels = 1;
    h->rows = h->r0[1];
    h->entries = h->e0[1];
    h->lists = 0;
  }
  const size_t R = (size_t)h->rows, E = (size_t)h->entries, C = E - (size_t)h->e0[1];
  int lv[2 * MR_LEVELS + 2] = {0};
  for (int l = 0; l < h->levels; l++) {
    lv[2 * l] = h->r0[l];
    lv[2 * l + 1] = h->n[l];
  }
  const struct {
    int id, both; /* both: needed for the sweeps alone as well */
    size_t bytes;
    const void *from;
  } want[] = {{B_SP, 1, (R / MR_SLICE + 1) * 4, h->sp}, {B_COL, 1, E * 4, h->col}, {B_MAP, 1, (size_t)h->e0[1] * 4, h->map}, {B_PERM, 1, (size_t)s->n * 4, h->perm},
              {B_VAL, 1, E * 4, NULL}, {B_S, 1, R * 4, NULL}, {B_DI, 1, R * 4, NULL}, {B_CP, 1, fine_only ? 64 : (R + 1) * 4, fine_only ? NULL : h->cp},
              {B_GP, 0, (C + 1) * 4, h->gp}, {B_GI, 0, (size_t)h->lists * 4 + 4, h->gi}, {B_AGG, 0, R * 4, h->agg}, {B_LV, 0, sizeof lv, lv},
              {B_B, 0, R * 4, NULL}, {B_X, 0, R * 4, NULL}, {B_T, 0, R * 4, NULL}, {B_Q, 0, R * 4, NULL}, {B_V, 0, R * 8, NULL}, {B_Y, 0, R * 8, NULL}, {B_Y2, 0, R * 8, NULL}};
  for (size_t i = 0; i < sizeof want / sizeof *want; i++)
    if (want[i].both || !fine_only) buffer(s, want[i].id, want[i].bytes, 0);
  for (size_t i = 0; i < sizeof want / sizeof *want; i++)
    if ((want[i].both || !fine_only) && want[i].from) put(s, want[i].id, want[i].from, want[i].bytes, CL_FALSE);
  if (!s->err) s->err = clFinish(s->d->q);
  if (st) st->build = now_ms() - t0;
  /* the lists stay on the device; only the sizes are needed here */
  const Hier sizes = *h;
  Hier drop = sizes;
  hier_free(&drop);
  *h = sizes;
  h->sp = h->col = h->map = h->gp = h->gi = h->agg = h->cp = h->perm = NULL;
  s->ready = !s->err;
  return s->err;
}

int sys_hierarchy(Sys *s, const int *ia, const int *ja, const double *a, int fine_only, Stats *st) { return levels_up(s, ia, ja, a, fine_only, NULL, st); }

/* ---------- the parts that run on the CPU, in double precision ---------- */
#define SUMS 12
typedef struct {
  const int *ia, *ja;
  const double *a, *d, *b[3];
  double *x[3], *keep;
  float *au, *su, *ru;
  const float *f; /* the correction: floats, pairs of floats or doubles */
  double sa, sr[3], sx[3], mean, *acc;
  const double *limits;
  int n, nc, kind, matrix, zero[3];
} Pass;
#define ROWS(p, blk) const int i0 = (blk) * PIECE, i1 = i0 + PIECE < (p)->n ? i0 + PIECE : (p)->n
static void pass_range(void *v, int blk) {
  Pass *p = v;
  double *o = p->acc + SUMS * blk, md = 0;
  ROWS(p, blk);
  for (int i = i0; i < i1; i++) {
    const double d = fabs(p->d[i]);
    if (!(d <= md)) md = d < 1e300 ? d : INFINITY; /* also when it is not a number */
  }
  o[0] = md;
  for (int c = 0; c < p->nc; c++) {
    double mb = 0, mx = 0;
    const double *b = p->b[c], *x = p->x[c];
    double *k = p->keep + (size_t)c * (size_t)p->n;
    for (int i = i0; i < i1; i++) {
      const double t = fabs(b[i]), u = fabs(x[i]);
      if (!(t <= mb)) mb = t < 1e300 ? t : INFINITY;
      if (!(u <= mx)) mx = u < 1e300 ? u : INFINITY;
      k[i] = x[i];
    }
    o[1 + 2 * c] = mb;
    o[2 + 2 * c] = mx;
  }
}
/* matrix and residuals in single precision. Sums: |row sum|, d, then per component r^2, largest |r|, and what rounding alone can leave of r^2 */
static void pass_upload(void *v, int blk) {
  Pass *p = v;
  double *o = p->acc + SUMS * blk;
  const int *ia = p->ia, *ja = p->ja, nc = p->nc;
  const double *a = p->a, sa = p->sa;
  ROWS(p, blk);
  double ss = 0, sd = 0, rr[3] = {0}, mr[3] = {0}, fl[3] = {0};
  for (int i = i0; i < i1; i++) {
    const double d = p->d[i];
    if (p->matrix) {
      double s = d;
      for (int k = ia[i]; k < ia[i + 1]; k++) {
        s += a[k];
        p->au[k] = (float)(a[k] * sa);
      }
      p->su[i] = (float)(s * sa);
      ss += fabs(s);
      sd += fabs(d);
    }
    for (int c = 0; c < nc; c++) {
      const double *x = p->x[c];
      double r = p->b[c][i];
      if (!p->zero[c]) {
        const double t = fabs(r) + fabs(d * x[i]);
        r -= d * x[i];
        for (int k = ia[i]; k < ia[i + 1]; k++) r -= a[k] * x[ja[k]];
        fl[c] += t * t;
      }
      rr[c] += r * r;
      if (!(fabs(r) <= mr[c])) mr[c] = fabs(r);
      p->ru[(size_t)c * (size_t)p->n + (size_t)i] = (float)(r * p->sr[c]);
    }
  }
  o[0] = ss;
  o[1] = sd;
  for (int c = 0; c < nc; c++) {
    o[2 + 3 * c] = rr[c];
    o[3 + 3 * c] = mr[c];
    o[4 + 3 * c] = fl[c];
  }
}
static void pass_add(void *v, int blk) {
  Pass *p = v;
  ROWS(p, blk);
  for (int c = 0; c < p->nc; c++) {
    double *x = p->x[c];
    const double k = p->sx[c];
    if (p->kind == 2) {
      const double *e = (const double *)(const void *)p->f;
      for (int i = i0; i < i1; i++) x[i] += (e[i] - p->mean) * k;
    } else if (p->kind == 1)
      for (int i = i0; i < i1; i++) x[i] += ((double)p->f[2 * i] + (double)p->f[2 * i + 1] - p->mean) * k;
    else {
      const float *e = p->f + (size_t)c * (size_t)p->n;
      for (int i = i0; i < i1; i++) x[i] += (double)e[i] * k;
    }
  }
}
/* mean of the correction: in a closed region the solution is free up to a constant, which must not wander off */
static void pass_mean(void *v, int blk) {
  Pass *p = v;
  double t = 0;
  ROWS(p, blk);
  if (p->kind == 2) {
    const double *e = (const double *)(const void *)p->f;
    for (int i = i0; i < i1; i++) t += e[i];
  } else
    for (int i = i0; i < i1; i++) t += (double)p->f[2 * i] + (double)p->f[2 * i + 1];
  p->acc[SUMS * blk] = t;
}
static void pass_check(void *v, int blk) {
  Pass *p = v;
  const int *ia = p->ia, *ja = p->ja, nc = p->nc;
  const double *a = p->a;
  double rr[3] = {0};
  ROWS(p, blk);
  for (int i = i0; i < i1; i++)
    for (int c = 0; c < nc; c++) {
      const double *x = p->x[c];
      double r = p->b[c][i] - p->d[i] * x[i];
      for (int k = ia[i]; k < ia[i + 1]; k++) r -= a[k] * x[ja[k]];
      rr[c] += r * r;
    }
  for (int c = 0; c < nc; c++) p->acc[SUMS * blk + c] = rr[c];
}
static void pass_restore(void *v, int blk) {
  Pass *p = v;
  ROWS(p, blk);
  for (int c = 0; c < p->nc; c++) memcpy(p->x[c] + i0, p->keep + (size_t)c * (size_t)p->n + i0, (size_t)(i1 - i0) * sizeof(double));
}
/* keeps the unknowns between lo and hi times what they were, and above least */
static void pass_limits(void *v, int blk) {
  Pass *p = v;
  ROWS(p, blk);
  const double lo = p->limits[1], hi = p->limits[2], least = p->limits[3];
  for (int c = 0; c < p->nc; c++) {
    double *x = p->x[c];
    const double *was = p->keep + (size_t)c * (size_t)p->n;
    for (int i = i0; i < i1; i++) {
      if (hi > 0) {
        if (!(x[i] > lo * was[i])) x[i] = lo * was[i];
        else if (x[i] > hi * was[i]) x[i] = hi * was[i];
      }
      if (least > -1e299 && !(x[i] > least)) x[i] = least;
    }
  }
}
static double total(const double *acc, int blocks, int which) {
  double t = 0;
  for (int b = 0; b < blocks; b++) t += acc[SUMS * b + which];
  return t;
}
static double largest(const double *acc, int blocks, int which) {
  double t = 0;
  for (int b = 0; b < blocks; b++)
    if (!(acc[SUMS * b + which] <= t)) t = acc[SUMS * b + which];
  return t;
}
static float *open_write(Sys *s, int id, size_t bytes, size_t at) {
  if (s->err) return NULL;
  if (s->host) return (float *)(void *)(s->host + at);
  void *p = clEnqueueMapBuffer(s->d->q, s->m[id], CL_TRUE, CL_MAP_WRITE_INVALIDATE_REGION, 0, bytes, 0, NULL, NULL, &s->err);
  if (s->err == -30) p = clEnqueueMapBuffer(s->d->q, s->m[id], CL_TRUE, CL_MAP_WRITE, 0, bytes, 0, NULL, NULL, &s->err);
  return p;
}
static void close_write(Sys *s, int id, void *p, size_t bytes) {
  if (!p) return;
  const int e = s->host ? clEnqueueWriteBuffer(s->d->q, s->m[id], CL_FALSE, 0, bytes, p, 0, NULL, NULL) : clEnqueueUnmapMemObject(s->d->q, s->m[id], p, 0, NULL, NULL);
  if (e && !s->err) s->err = e;
}
/* what the solves share: ranges, transfers, the correction and the check. kind: which plan */
typedef struct {
  Sys *s;
  Pass p;
  Stats *st;
  int blocks, kind;
  double t, r0[3], now[3], res[3], floor[3], mr[3];
} Job;
static void lap(Job *j, double *slot) {
  const double t = now_ms();
  *slot += t - j->t;
  j->t = t;
}
static size_t place(const Sys *s, int id) { /* in the pinned memory */
  const size_t N = (size_t)s->n * 4, Z = (size_t)s->nnz * 4;
  return id == B_AU ? 0 : id == B_SU ? Z : Z + N;
}
/* 1: nothing to do, 0: go on, below 0: an error */
static int job_open(Job *j, int fresh) {
  Sys *s = j->s;
  Pass *p = &j->p;
  j->t = now_ms();
  if (s->err) return s->err;
  if (!s->ready) return MR_STUCK;
  room(s, p->nc);
  if (s->err) return s->err;
  p->n = s->n;
  j->blocks = (s->n + PIECE - 1) / PIECE;
  p->keep = s->keep;
  if (!(p->acc = malloc((size_t)j->blocks * SUMS * sizeof(double)))) return MR_MEMORY;
  pool_run(pass_range, p, j->blocks);
  const double md = largest(p->acc, j->blocks, 0);
  int work = 0;
  if (!(md < 1e300)) return MR_NAN;
  for (int c = 0; c < p->nc; c++) {
    const double mb = largest(p->acc, j->blocks, 1 + 2 * c), mx = largest(p->acc, j->blocks, 2 + 2 * c), big = fmax(mb, md * mx);
    if (!(mb < 1e300) || !(mx < 1e300) || !(big < 1e300)) return MR_NAN;
    p->zero[c] = mx == 0;
    p->sr[c] = big > 0 ? 1 / big : 0;
    if (big > 0) work = 1;
  }
  if (!work) return 1;
  if (!(md > 0)) return MR_NAN;
  p->matrix = fresh || !s->on_device;
  if (p->matrix) s->sa = 1 / md;
  p->sa = s->sa;
  return 0;
}
/* residual (and matrix, the first time) to the device; 1 when it is down to rounding, or at the goal already */
static int job_send(Job *j, int first, double tol) {
  Sys *s = j->s;
  Pass *p = &j->p;
  const size_t N = (size_t)s->n, Z = (size_t)s->nnz;
  p->au = p->matrix ? open_write(s, B_AU, Z * 4, place(s, B_AU)) : NULL;
  p->su = p->matrix ? open_write(s, B_SU, N * 4, place(s, B_SU)) : NULL;
  p->ru = open_write(s, B_RU, N * 4 * (size_t)p->nc, place(s, B_RU));
  if (s->err) return s->err;
  pool_run(pass_upload, p, j->blocks);
  if (p->matrix) {
    const int closed = total(p->acc, j->blocks, 0) <= 1e-10 * total(p->acc, j->blocks, 1);
    if (closed) memset(p->su, 0, N * 4);
    if (closed != s->closed) plans_clear(s);
    s->closed = closed;
    close_write(s, B_AU, p->au, Z * 4);
    close_write(s, B_SU, p->su, N * 4);
  }
  close_write(s, B_RU, p->ru, N * 4 * (size_t)p->nc);
  int done = 1;
  for (int c = 0; c < p->nc; c++) {
    j->now[c] = sqrt(total(p->acc, j->blocks, 2 + 3 * c));
    j->mr[c] = largest(p->acc, j->blocks, 3 + 3 * c);
    j->floor[c] = 4 * DBL_EPSILON * sqrt(total(p->acc, j->blocks, 4 + 3 * c));
    if (!(j->now[c] < 1e300)) return MR_NAN;
    if (first) j->r0[c] = j->now[c];
    if (j->now[c] > fmax(j->floor[c], 1e-300) && (first || j->now[c] > tol * j->r0[c])) done = 0;
  }
  Plan *q = done || s->err ? NULL : plan(s, j->kind);
  if (q && p->matrix) {
    run(s, &q->setup);
    j->st->launches += q->setup.n;
    s->on_device = !s->err;
  }
  p->matrix = 0;
  lap(j, &j->st->upload);
  return s->err ? s->err : done;
}
/* the correction from the device to x, then the true residual */
static int job_take(Job *j) {
  Sys *s = j->s;
  Pass *p = &j->p;
  const size_t bytes = (size_t)s->n * 4 * (size_t)(p->nc < 2 && j->kind <= P_CR ? 2 : p->nc);
  void *q = NULL;
  p->kind = j->kind > P_CR ? 0 : s->d->fp64 ? 2 : 1;
  if (s->err) return s->err;
  if (s->host) {
    q = s->host + place(s, B_RU) + (size_t)s->n * 4 * (size_t)p->nc;
    s->err = clEnqueueReadBuffer(s->d->q, s->m[B_OUT], CL_TRUE, 0, bytes, q, 0, NULL, NULL);
  } else q = clEnqueueMapBuffer(s->d->q, s->m[B_OUT], CL_TRUE, CL_MAP_READ, 0, bytes, 0, NULL, NULL, &s->err);
  if (s->err) return s->err;
  p->f = q;
  p->mean = 0;
  if (s->closed && p->kind) {
    pool_run(pass_mean, p, j->blocks);
    p->mean = total(p->acc, j->blocks, 0) / s->n;
  }
  pool_run(pass_add, p, j->blocks);
  for (int c = 0; c < p->nc; c++) p->zero[c] = 0;
  if (!s->host) s->err = clEnqueueUnmapMemObject(s->d->q, s->m[B_OUT], q, 0, NULL, NULL);
  lap(j, &j->st->download);
  pool_run(pass_check, p, j->blocks);
  lap(j, &j->st->check);
  j->st->residual = 0;
  for (int c = 0; c < p->nc; c++) {
    j->res[c] = sqrt(total(p->acc, j->blocks, c));
    if (!(j->res[c] < 1e300)) return MR_NAN;
    if (j->r0[c] > 0) j->st->residual = fmax(j->st->residual, j->res[c] / j->r0[c]);
  }
  j->st->rounds++;
  return s->err;
}
static int job_close(Job *j, int code) {
  Sys *s = j->s;
  if (!code && s->err) code = s->err;
  if (!code)
    for (int c = 0; c < j->p.nc; c++)
      if (j->res[c] > fmax(j->r0[c] * 1.0001, j->floor[c])) code = MR_WRONG;
  if (code < 0 && j->p.acc && j->st->rounds > 0) pool_run(pass_restore, &j->p, j->blocks); /* leave the caller's guess as it was */
  if (code < 0) s->on_device = 0;
  free(j->p.acc);
  return code < 0 ? code : 0;
}
/* conjugate residuals: the direction that step k writes, and how many there are */
static void direction(Sys *s, const Plan *p, int k) {
  const cl_uint at = (cl_uint)(k % s->kept), m = (cl_uint)(k < s->kept ? k + 1 : s->kept);
  const Call *c = &p->iter.c[p->kept];
  arg(s, c[0].k, 11, 4, &at);
  arg(s, c[0].k, 12, 4, &m);
  arg(s, c[1].k, 4, 4, &at);
  arg(s, c[1].k, 5, 4, &m);
  arg(s, c[2].k, 8, 4, &at);
  arg(s, c[2].k, 9, 4, &m);
  arg(s, c[3].k, 5, 4, &at);
  arg(s, c[4].k, 9, 4, &at);
}
static void forget(Sys *s) { /* no direction is kept yet */
  static const float zero[2 * KEPT] = {0};
  if (!s->err) s->err = clEnqueueWriteBuffer(s->d->q, s->m[B_S0], CL_FALSE, 96 * 4, sizeof zero, zero, 0, NULL, NULL);
}
int sys_solve(Sys *s, const int *ia, const int *ja, const double *a, const double *d, double *x, const double *b, double tol, int max, int sym, Stats *st) {
  Job j = {.s = s, .p = {.ia = ia, .ja = ja, .a = a, .d = d, .b = {b}, .x = {x}, .nc = 1}, .st = st, .kind = sym ? P_CG : P_CR};
  int code = job_open(&j, 1), its = 0;
  double best = INFINITY;
  for (int round = 0; !code; round++) {
    code = job_send(&j, !round, tol);
    if (code) break;
    Plan *p = plan(s, j.kind);
    if (!p) break;
    const double scale = 1 / (j.mr[0] * j.p.sr[0]), n0 = j.now[0] * j.p.sr[0] * scale, goal = fmax(fmax(tol * j.r0[0], j.floor[0]) / j.now[0], 1e-5) * n0; /* five digits at most, then start again from the true residual */
    const float fs = (float)scale;
    arg(s, p->start.c[0].k, 8, sizeof fs, &fs);
    run(s, &p->start);
    if (!sym) forget(s);
    if (!s->err) s->err = clFlush(s->d->q);
    float S[8] = {0};
    double low = INFINITY;
    int k = 0, at_low = 0, stalled = 0;
    while (k < max && !s->err) {
      if (!sym) direction(s, p, k);
      run(s, &p->iter);
      st->launches += p->iter.n;
      k++;
      if (s->err) break;
      if (!round && k + 1 < s->expect[j.kind] && k < max) s->err = clFlush(s->d->q);
      else {
        s->err = clEnqueueReadBuffer(s->d->q, s->m[B_S0], CL_TRUE, 0, sizeof S, S, 0, NULL, NULL);
        if (s->err) break;
        const double rn = sqrt((double)S[4]);
        if (!(rn < 1e18)) code = MR_NAN;
        if (rn < 0.9 * low) low = rn, at_low = k;
        stalled = S[6] != 0 || rn > 30 * low || k - at_low > 15;
        if (code || stalled || rn <= goal) break;
      }
    }
    if (!round) s->expect[j.kind] = k;
    its += k;
    if (code || s->err) break;
    run(s, &p->finish);
    if (!s->err) s->err = clFlush(s->d->q);
    j.p.sx[0] = j.p.sa * j.mr[0];
    if (!s->err && !s->host) s->err = clFinish(s->d->q);
    lap(&j, &st->iterate);
    code = job_take(&j);
    if (code) break;
    if (j.res[0] <= fmax(tol * j.r0[0] * 1.02, j.floor[0])) break;
    if (stalled && sym && its < max) { /* the cycle is not exactly symmetric, which conjugate gradients do not always forgive: go on with a method that cannot lose ground */
      sym = 0;
      j.kind = P_CR;
      best = j.res[0];
      continue;
    }
    if (its >= max || j.res[0] > 0.5 * best || round >= 7) { /* out of time or no longer getting anywhere: near the goal will do, otherwise the processor takes it */
      if (j.res[0] > fmax(3 * tol * j.r0[0], j.floor[0])) code = MR_STUCK;
      break;
    }
    best = j.res[0];
  }
  st->iterations = its;
  return job_close(&j, code);
}
int sys_relax(Sys *s, const int *ia, const int *ja, const double *a, const double *d, int nc, double *const *x, const double *const *b, double tol, int max, int fresh,
              int first, const double *limits, Stats *st) {
  Job j = {.s = s, .p = {.ia = ia, .ja = ja, .a = a, .d = d, .nc = nc, .limits = limits && limits[0] != 0 ? limits : NULL}, .st = st, .kind = nc == 1 ? P_V1 : nc == 2 ? P_V2 : P_V4};
  for (int c = 0; c < nc; c++) {
    j.p.x[c] = x[c];
    j.p.b[c] = b[c];
  }
  int code = job_open(&j, fresh), total_sweeps = 0;
  for (int round = 0; !code; round++) {
    code = job_send(&j, !round, tol);
    if (code) break;
    Plan *p = plan(s, j.kind);
    if (!p) break;
    float fs[4] = {0};
    double goal[3] = {0};
    for (int c = 0; c < nc; c++) {
      const double m = j.mr[c] * j.p.sr[c];
      fs[c] = m > 0 ? (float)(1 / m) : 0;
      goal[c] = j.mr[c] > 0 ? fmax(tol * j.r0[c], j.floor[c]) / j.mr[c] : 0;
      j.p.sx[c] = j.p.sa * j.mr[c];
    }
    const cl_uint k = (cl_uint)nc;
    arg(s, p->start.c[0].k, 5, 4, &k);
    arg(s, p->start.c[0].k, 6, sizeof fs, fs);
    run(s, &p->start);
    int sweeps = 0, todo = !round && first > 1 ? first : 3, good = 0;
    double worst = 0;
    while (!s->err && !good && sweeps < max) {
      float S[4] = {0};
      for (int i = 0; i < todo; i++) launch(s, &p->iter.c[(sweeps + i) & 1]);
      sweeps += todo;
      st->launches += todo + 1;
      launch(s, &p->iter.c[2]);
      if (!s->err) s->err = clEnqueueReadBuffer(s->d->q, s->m[B_S0], CL_TRUE, 0, sizeof S, S, 0, NULL, NULL);
      good = 1; /* S belongs to the state before the last sweep, and one sweep takes off half or more */
      worst = 0;
      for (int c = 0; c < nc; c++) {
        const double r = sqrt((double)S[c]);
        if (!(r < 1e18)) code = MR_NAN;
        if (goal[c] > 0 && r > worst * goal[c]) worst = r / goal[c];
      }
      if (code) break;
      if (worst > 1.5) good = 0;
      todo = 2;
    }
    if (!round) st->next = worst < 0.4 && sweeps > 2 ? sweeps - 1 : sweeps; /* a good number to start with next time */
    total_sweeps += sweeps;
    if (code || s->err) break;
    const Call *end = &p->finish.c[sweeps & 1];
    arg(s, end->k, 4, 4, &k);
    launch(s, end);
    if (!s->err && !s->host) s->err = clFinish(s->d->q);
    lap(&j, &st->iterate);
    code = job_take(&j);
    if (code) break;
    int fine = 1;
    for (int c = 0; c < nc; c++)
      if (j.res[c] > fmax(tol * j.r0[c] * 1.02, j.floor[c])) fine = 0;
    if (fine) break;
    if (round >= 5 || total_sweeps >= max) {
      if (st->residual > 3 * tol) code = MR_STUCK;
      break;
    }
    st->next++;
  }
  st->iterations = total_sweeps;
  /* also when there was nothing to solve: the old values may lie outside the limits */
  if (j.p.limits && code >= 0 && !s->err && j.p.acc) {
    int good = 1;
    for (int c = 0; c < nc; c++)
      if (j.res[c] > fmax(j.r0[c] * 1.0001, j.floor[c])) good = 0;
    if (good) pool_run(pass_limits, &j.p, j.blocks);
  }
  return job_close(&j, code);
}

#include "flow.inc.c"
