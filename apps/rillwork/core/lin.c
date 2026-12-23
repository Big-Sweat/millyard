/* Solvers for the transport equations: DILU-preconditioned BiCGStab and Gauss-Seidel, both in blocks. One to three systems at a time. */
#include "core.h"
#define CAT_(a, b) a##b
#define CAT(a, b) CAT_(a, b)
/* keep x between lo and hi times what it was (hi 0: no such limits), and above least (-1e300: no floor) */
INL double clip1(double x, double was, double lo, double hi, double least) {
  if (hi > 0) {
    if (!(x > lo * was)) x = lo * was;
    else if (x > hi * was) x = hi * was;
  }
  return least > -1e299 && !(x > least) ? least : x;
}
typedef struct {
  Obj o;
  const Plan *P;
  int nl, nu, no;
  void *V, *D, *E; /* entries L, U, O; diagonal; one over the incomplete-factor diagonal: float, or double when size is 8 */
  void *W[8], *R;
  double *s1, *s2;
  int size, lanes, loaded;
} Ilu;
typedef struct {
  const Ilu *I;
  const int *ia, *ja;
  const double *a, *d;
  int step, nv, first, load, clip;
  double *X[4];
  const double *B[4];
  double be[4], al[4], w[4], scale[4], back[4], lo, hi, least;
  double *s1, *s2;
} BiA;
typedef struct {
  const Plan *P;
  const double *a, *d;
  double *X[4];
  const double *B[4];
  double *W;
  int nv, sweeps, way, clip;
  double lo, hi, least;
} GsA;
#define NV 1
#include "gs.inc"
#define NV 2
#include "gs.inc"
#define NV 4
#include "gs.inc"
#define RT float
#define RN f
#define NV 1
#include "lin.inc"
#define NV 2
#include "lin.inc"
#define NV 4
#include "lin.inc"
#undef RT
#undef RN
#define RT double
#define RN d
#define NV 1
#include "lin.inc"
#define NV 2
#include "lin.inc"
#define NV 4
#include "lin.inc"

static void ilu_empty(Ilu *I) {
  free64(I->V);
  free64(I->D);
  free64(I->E);
  for (int i = 0; i < 8; i++) {
    free64(I->W[i]);
    I->W[i] = 0;
  }
  free64(I->R);
  I->V = I->D = I->E = I->R = 0;
  I->lanes = 0;
}
static void ilu_drop(Obj *o) {
  Ilu *I = (Ilu *)o;
  ilu_empty(I);
  free64(I->s1);
  free64(I->s2);
  free(I);
}
static void k_iluNew(Call *c) {
  Plan *P = (Plan *)c->h;
  Ilu *I = calloc(1, sizeof *I);
  I->P = P;
  I->nl = P->A.pl[P->n];
  I->nu = P->A.pu[P->n];
  I->no = P->A.po[P->A.nO];
  I->s1 = alloc64(sizeof(double) * 4 * (size_t)(P->nB + 1));
  I->s2 = alloc64(sizeof(double) * 4 * (size_t)(P->nB + 1));
  I->o = (Obj){3, P->n, P->o.nnz, 0, 0, 0, ilu_drop, sizeof *I};
  c->made = &I->o;
}
/* iluSolve(h, ia, ja, a, d, x0, x1?, x2?, b0, b1?, b2?, q: [tol, max, systems, new matrix, clip, lo, hi, least] -> [iterations]) */
static void k_iluSolve(Call *c) {
  Ilu *I = (Ilu *)c->h;
  const int nv = (int)c->q[2], L = nv == 3 ? 4 : nv, nB = I->P->nB, max = (int)c->q[1];
  const double tol = c->q[0];
  if (nv < 1 || nv > 3 || c->nq < 8) {
    c->err = "one to three systems at a time";
    return;
  }
  /* one or two digits are asked for as a rule: single precision gives them with half the memory traffic */
  const int size = tol < 1e-4 ? 8 : 4;
  if (I->lanes < L || I->size != size) {
    const size_t n = (size_t)I->P->n + 4;
    ilu_empty(I);
    I->V = alloc64((size_t)size * ((size_t)I->nl + I->nu + I->no + 1));
    I->D = alloc64((size_t)size * n);
    I->E = alloc64((size_t)size * n);
    for (int i = 0; i < 8; i++) I->W[i] = alloc64((size_t)size * (size_t)L * n);
    I->R = alloc64(sizeof(double) * (size_t)L * n);
    I->o.bytes = sizeof *I + (size_t)size * ((size_t)I->nl + I->nu + I->no + 2 * n) + (8 * (size_t)size + 8) * (size_t)L * n;
    I->lanes = L;
    I->size = size;
    I->loaded = 0;
  }
  const Task fn = size == 4 ? (L == 1 ? bi1f : L == 2 ? bi2f : bi4f) : (L == 1 ? bi1d : L == 2 ? bi2d : bi4d);
  BiA a = {.I = I, .ia = c->p[0], .ja = c->p[1], .a = c->p[2], .d = c->p[3], .nv = nv, .s1 = I->s1, .s2 = I->s2, .load = c->q[3] != 0 || !I->loaded,
           .clip = c->q[4] != 0, .lo = c->q[5], .hi = c->q[6], .least = c->q[7]};
  for (int m = 0; m < nv; m++) {
    a.X[m] = c->p[4 + m];
    a.B[m] = c->p[7 + m];
    if (!a.X[m] || !a.B[m]) {
      c->err = "missing system";
      return;
    }
  }
  double n0[4], rho[4], rh[4], d1[4], d2[4], rn[4]; /* rn: squared residual that each system has reached */
  int on[4] = {0, 0, 0, 0}, left = 0, it = 0;
#define STEP(s)                                                                                                                                      \
  do {                                                                                                                                               \
    a.step = s;                                                                                                                                      \
    par(nB, fn, &a);                                                                                                                                 \
  } while (0)
#define SUMS(to, from)                                                                                                                               \
  for (int m = 0; m < L; m++) {                                                                                                                      \
    double s = 0;                                                                                                                                    \
    for (int b = 0; b < nB; b++) s += from[4 * b + m];                                                                                               \
    to[m] = s;                                                                                                                                       \
  }
  /* a system that is done keeps zero step lengths while the others go on */
#define OFF(m)                                                                                                                                       \
  do {                                                                                                                                               \
    on[m] = 0;                                                                                                                                       \
    left--;                                                                                                                                          \
  } while (0)
  STEP(0);
  I->loaded = 1;
  SUMS(n0, a.s1)
  for (int m = 0; m < L; m++) {
    on[m] = m < nv && n0[m] > 1e-300;
    left += on[m];
    a.back[m] = on[m] ? sqrt(n0[m] / I->P->n) : 0;
    a.scale[m] = on[m] && a.back[m] > 0 ? 1 / a.back[m] : 0;
    rho[m] = a.al[m] = a.w[m] = 1;
    rn[m] = rh[m] = n0[m] = on[m] ? I->P->n : 0; /* the squared residual after scaling */
  }
  a.first = 1;
  const int any = left;
  int worse = 0; /* The residual of this method goes up and down. Stopped at its step limit on the way up, it once left 139 times what it was given, which showed as
                    a spike in the turbulence of a transonic foil. So it may go on while a system stands worse than at the start, up to four times the limit. */
  for (; (it < max || (worse && it < 4 * max)) && left; it++) {
    for (int m = 0; m < L; m++) {
      if (on[m] && fabs(rh[m]) < 1e-300) OFF(m);
      a.be[m] = on[m] ? rh[m] / rho[m] * a.al[m] / a.w[m] : 0;
      rho[m] = rh[m];
    }
    if (!left) break;
    STEP(2);
    a.first = 0;
    STEP(3);
    SUMS(d1, a.s1)
    for (int m = 0; m < L; m++) {
      if (on[m] && !(fabs(d1[m]) > 1e-300)) OFF(m);
      a.al[m] = on[m] ? rho[m] / d1[m] : 0;
    }
    if (!left) break;
    STEP(4);
    STEP(5);
    SUMS(d1, a.s1)
    SUMS(d2, a.s2)
    for (int m = 0; m < L; m++) a.w[m] = on[m] && d2[m] > 0 ? d1[m] / d2[m] : 0;
    STEP(6);
    SUMS(d1, a.s1)
    SUMS(rh, a.s2)
    for (int m = 0; m < L; m++)
      if (on[m]) {
        rn[m] = d1[m];
        if (d1[m] < tol * tol * n0[m] || a.w[m] == 0) OFF(m);
      }
    worse = 0;
    for (int m = 0; m < L; m++) worse |= on[m] && !(rn[m] <= n0[m]);
  }
  for (int m = 0; m < L; m++)
    if (!(rn[m] <= n0[m])) a.back[m] = 0; /* no better after all: the values stay as they were */
  if ((any && !a.first) || a.clip) {
    if (a.first)
      for (int m = 0; m < L; m++) a.back[m] = 0; /* nothing was solved, only the limits apply */
    STEP(7);
  }
  c->q[0] = it;
#undef STEP
#undef SUMS
#undef OFF
}
/* gs(plan, a, d, x0, x1?, x2?, b0, b1?, b2?, q: [systems, sweeps, pattern, clip, lo, hi, least]); bit i of the pattern set: sweep i runs backward */
static void k_gs(Call *c) {
  Plan *P = (Plan *)c->h;
  const int nv = (int)c->q[0], L = nv == 3 ? 4 : nv;
  if (nv < 1 || nv > 3 || c->nq < 7) {
    c->err = "one to three systems at a time";
    return;
  }
  GsA a = {.P = P, .a = c->p[0], .d = c->p[1], .nv = nv, .sweeps = (int)c->q[1], .way = (int)c->q[2], .W = plan_work(P, (size_t)L * (size_t)(P->n + 4)),
           .clip = c->q[3] != 0, .lo = c->q[4], .hi = c->q[5], .least = c->q[6]};
  for (int m = 0; m < nv; m++) {
    a.X[m] = c->p[2 + m];
    a.B[m] = c->p[5 + m];
    if (!a.X[m] || !a.B[m]) {
      c->err = "missing system";
      return;
    }
  }
  par(P->nB, L == 1 ? gsin1 : L == 2 ? gsin2 : gsin4, &a);
  par(P->nB, L == 1 ? gs1 : L == 2 ? gs2 : gs4, &a);
}

/* ---------- plain products in the caller's order: every row stands alone, so any split gives the same digits ---------- */
typedef struct {
  const int *ia, *ja;
  const double *a, *d, *x;
  double *y;
  int n, nB;
} MulA;
#define LO(n, b, nB) ((int)((int64_t)(n) * (b) / (nB)))
static void mul_task(void *a_, int b, int t) {
  (void)t;
  const MulA *A = a_;
  const int hi = LO(A->n, b + 1, A->nB);
  for (int i = LO(A->n, b, A->nB); i < hi; i++) {
    double s = A->d[i] * A->x[i];
    for (int k = A->ia[i]; k < A->ia[i + 1]; k++) s += A->a[k] * A->x[A->ja[k]];
    A->y[i] = s;
  }
}
/* mul(none, ia, ja, a, d, x, y, q: [n]) */
static void k_mul(Call *c) {
  const int n = (int)c->q[0];
  if (c->len[0] < n + 1 || c->len[3] < n || c->len[4] < n || c->len[5] < n) {
    c->err = "product: arrays too short";
    return;
  }
  MulA a = {c->p[0], c->p[1], c->p[2], c->p[3], c->p[4], c->p[5], n, imax(1, imin(256, n / 512))};
  par(a.nB, mul_task, &a);
}
