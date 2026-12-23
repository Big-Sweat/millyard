/* Millrace native core: shared types and helpers. C11 with clang/gcc vector types, no dependencies beyond the system. */
#ifndef MR_CORE_H
#define MR_CORE_H
#include <math.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* ---------- thread pool (pool.c) ----------
   par() hands blocks 0..n-1 of a task to the threads. Every thread starts on its own share of the blocks and helps the others when it is done,
   so fast and slow cores finish together. Which thread runs a block must never matter for the result. */
typedef void (*Task)(void *arg, int block, int thread);
void par(int n, Task fn, void *arg);
int pool_threads(void);
int pool_max(void);
void pool_set(int threads, int spin_us); /* threads 0: all; spin_us < 0: automatic */
void *scratch(int thread, size_t bytes); /* reusable work memory of one thread, 64-byte aligned */
double pool_now(void);                   /* seconds */
extern double pool_serial, pool_wall;    /* time spent in regions that ran on one thread, and in all regions (measured when pool_clock is set) */
extern int pool_clock;
extern double pool_modelled, pool_regions, pool_fast, pool_slow, pool_rate, pool_cost;
void *alloc64(size_t bytes);
void free64(void *p);

/* ---------- native objects handed to JavaScript as external values ---------- */
typedef struct Obj {
  int kind;
  int n, nnz, nf, nInt, nb; /* sizes, used to check the arrays that come with a call */
  void (*drop)(struct Obj *);
  size_t bytes;
} Obj;

/* A sparse matrix pattern in block order. Rows are numbered block by block; the entries of a row are split into those left of the
   diagonal inside the block (L), right of it inside the block (U), and those that reach other blocks (O, only for the rows in ro). */
typedef struct {
  int n, nB, nO;
  int *bs;            /* nB+1: first row of every block */
  int *pl, *pu;       /* n+1 */
  uint16_t *jl, *ju;  /* column counted from the start of the block */
  int *os;            /* nB+1: first entry of ro for every block */
  int *ro, *po, *jo;  /* rows that reach other blocks, their ranges, global columns */
  int maxb;           /* largest block */
} Pat;

/* What is worked out once per mesh */
typedef struct {
  Obj o;
  int n, nB;
  int *ord, *inv; /* block order -> caller's cell number, and back */
  Pat A;
  int *kl, *ku, *ko; /* where each entry sits in the caller's a[] */
  int *tl;           /* for entry k of L: position in U of its mirror image */
  /* interior faces by block, each block's in ascending order and padded to a multiple of 4; a face between two blocks appears in both */
  int nfe;
  int *fs;
  int *ff, *fP, *fN;  /* face, owner and neighbour in the caller's numbering */
  uint16_t *lP, *lN;  /* slot inside the block; the block's size stands for "not mine" */
  uint8_t *own;       /* 1 where this block is the one to write per-face results */
  double *rPx, *rPy, *rPz, *rNx, *rNy, *rNz, *Sx, *Sy, *Sz, *gD, *fw, *skx, *sky, *skz, *pSx, *pSy;
  double *geo;
  size_t geoCap;
  int two, axi, skew;
  /* boundary faces by block */
  int *hs, *hf;
  uint16_t *hl;
  double *bgeo; /* per boundary face in block order: rP 3, d 3, S 3, gD, Sm, pS 2 (see BG_*) */
  double *work; /* scratch vectors shared by the kernels of this mesh */
  size_t workCap;
  double *carry; /* per cell in the caller's order: what the momentum assembly hands to momEnd (sum of a u, v, w of the neighbours, sum of a) */
  double *part;  /* per block sums */
} Plan;
enum { BG_RX, BG_RY, BG_RZ, BG_DX, BG_DY, BG_DZ, BG_SX, BG_SY, BG_SZ, BG_GD, BG_SM, BG_PX, BG_PY, BG_N };

/* ---------- a call from JavaScript ---------- */
typedef struct {
  Obj *h;
  void *p[72];
  int len[72];
  double *q; /* numbers in and out */
  int nq;
  Obj *made; /* set by functions that create an object */
  const char *err;
} Call;
typedef struct {
  const char *name;
  void (*fn)(Call *);
  const char *sig;     /* see kernels.c */
  const char *arrays;  /* names of the arrays and of the numbers, in order, for native.js; empty for the few functions called by position */
  const char *numbers;
} Kernel;
/* Kernels with many arrays list them once, as X(type, name, "signature"); structure, checks and argument order all come from that list */
#define KA_FIELD(t, name, sig) t name;
#define KA_SIG(t, name, sig) " " sig
#define KA_NAME(t, name, sig) #name " "
#define KA_LOAD(t, name, sig) a.name = c->p[i_++];
#define KQ_FIELD(name) double name;
#define KQ_NAME(name) #name " "
#define CD const double *
#define MD double *
#define CI const int *
#define CB const uint8_t *
#define NUMBERS(T, c) (c->nq * sizeof(double) >= sizeof(T) ? *(const T *)c->q : (T){0})
typedef struct {
  const char *isa;
  const Kernel *k;
  int count;
} KernelSet;

/* ---------- vectors of four doubles; the compiler splits them where the machine has narrower ones ---------- */
typedef double vd __attribute__((vector_size(32)));
typedef int64_t vl __attribute__((vector_size(32)));
typedef double v2d __attribute__((vector_size(16)));
typedef float vf4 __attribute__((vector_size(16)));
#define INL static inline __attribute__((always_inline))
#define RESTRICT __restrict
INL vd ld(const double *p) {
  vd v;
  memcpy(&v, p, 32);
  return v;
}
INL void st(double *p, vd v) { memcpy(p, &v, 32); }
INL vd sp(double x) { return (vd){x, x, x, x}; }
INL vd ga(const double *p, const int *i) { return (vd){p[i[0]], p[i[1]], p[i[2]], p[i[3]]}; }
INL vd gal(const double *p, const uint16_t *i) { return (vd){p[i[0]], p[i[1]], p[i[2]], p[i[3]]}; }
INL vd sel(vl m, vd a, vd b) { return (vd)((m & (vl)a) | (~m & (vl)b)); }
INL vd vmax(vd a, vd b) { return sel(a > b, a, b); } /* Math.max for ordinary numbers */
INL vd vmin(vd a, vd b) { return sel(a < b, a, b); }
INL vd vabs(vd a) { return (vd)((vl)a & 0x7fffffffffffffffLL); }
INL vd vsqrt(vd a) { return __builtin_elementwise_sqrt(a); }
/* rows a, b, c, d of four numbers each to columns */
INL void tr4(vd *a, vd *b, vd *c, vd *d) {
  vd p = __builtin_shufflevector(*a, *b, 0, 4, 2, 6), q = __builtin_shufflevector(*a, *b, 1, 5, 3, 7);
  vd r = __builtin_shufflevector(*c, *d, 0, 4, 2, 6), s = __builtin_shufflevector(*c, *d, 1, 5, 3, 7);
  *a = __builtin_shufflevector(p, r, 0, 1, 4, 5);
  *b = __builtin_shufflevector(q, s, 0, 1, 4, 5);
  *c = __builtin_shufflevector(p, r, 2, 3, 6, 7);
  *d = __builtin_shufflevector(q, s, 2, 3, 6, 7);
}
/* three numbers per cell, for four cells, to columns; never reads past the end of the array */
INL vd g3(const double *G, int c) {
  const double *p = G + 3 * (size_t)c;
  return (vd){p[0], p[1], p[2], 0};
}
INL void ga3(const double *G, const int *id, vd *x, vd *y, vd *z) {
  vd a = g3(G, id[0]), b = g3(G, id[1]), c = g3(G, id[2]), d = g3(G, id[3]);
  tr4(&a, &b, &c, &d);
  *x = a;
  *y = b;
  *z = c;
}
/* add rows (x, y, z, w) of four faces to the sums of the cells in slots l */
INL void scatter(vd *RESTRICT s, const uint16_t *l, vd x, vd y, vd z, vd w) {
  tr4(&x, &y, &z, &w);
  s[l[0]] += x;
  s[l[1]] += y;
  s[l[2]] += z;
  s[l[3]] += w;
}
INL double dmax(double a, double b) { return a > b ? a : b; }
INL double dmin(double a, double b) { return a < b ? a : b; }
INL int imin(int a, int b) { return a < b ? a : b; }
INL int imax(int a, int b) { return a > b ? a : b; }
#endif
