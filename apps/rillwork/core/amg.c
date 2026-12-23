/* Algebraic multigrid in block order, and the Krylov solvers around it.
   Same method as AMG in solver.js (twice pairwise aggregation, symmetric Gauss-Seidel, coarse correction scaled for least energy), except that
   cells pair up only inside their block, and smoothing is Gauss-Seidel inside a block with the values of other blocks held for one double sweep.
   The cycle runs in single precision, which halves the memory traffic; the solvers around it work in double precision. */
#include "core.h"
#ifndef REAL
#define REAL float
#endif
typedef REAL real;
#define SMALL 1000 /* levels below this many rows are not worth waking other threads for */

typedef struct {
  const Pat *A;
  Pat own;
  int nl, nu, no;
  double *V, *D;    /* entries L, U, O one after the other, and the diagonal */
  real *v, *d, *di; /* the same scaled and in single precision; one over the diagonal */
  int *agg, *cs;    /* coarse row of every row; first coarse row of every block */
  int *dest;        /* where an entry goes in the coarse V, or -1 for the coarse diagonal */
  int merge;        /* blocks that make up one block of the next level */
  real *x, *z, *b, *c1, *v1; /* c1, v1: first direction of a Krylov step on this level and its image */
} Level;
typedef struct {
  Obj o;
  const Plan *P;
  Level L[16];
  int nL, ready, krylov; /* levels below the finest that take two steps of conjugate gradients instead of one cycle */
  double ms;        /* scaling of the matrix in single precision */
  double rs;        /* scaling of the right-hand side of the present cycle */
  const double *r;  /* what the cycle works on */
  const double *q;  /* second vector for the products formed on the way */
  double *w[10], *g[16], *s1, *s2, *s3;
} Amg;

typedef struct {
  Task fn;
  void *arg;
  int n;
} Inline;
static void inline_task(void *a_, int b, int t) {
  Inline *a = a_;
  (void)b;
  for (int i = 0; i < a->n; i++) a->fn(a->arg, i, t);
}
static void run(int n, int small, Task fn, void *arg) {
  if (small) {
    Inline a = {fn, arg, n};
    par(1, inline_task, &a);
  } else
    par(n, fn, arg);
}
static double total(const double *v, int n) {
  double s = 0;
  for (int i = 0; i < n; i++) s += v[i];
  return s;
}

static void level_drop(Level *f) {
  Pat *A = &f->own;
  void *all[] = {A->bs, A->pl, A->pu, A->jl, A->ju, A->os, A->ro, A->po, A->jo, f->V, f->D, f->v, f->d, f->di, f->agg, f->cs, f->dest, f->x, f->z, f->b, f->c1, f->v1};
  for (size_t i = 0; i < sizeof all / sizeof *all; i++) free64(all[i]);
  memset(f, 0, sizeof *f);
}
static void amg_drop(Obj *o) {
  Amg *m = (Amg *)o;
  for (int l = 0; l < 16; l++) level_drop(&m->L[l]);
  for (int i = 0; i < 10; i++) free64(m->w[i]);
  for (int i = 0; i < 16; i++) free64(m->g[i]);
  free64(m->s1);
  free64(m->s2);
  free64(m->s3);
  free(m);
}

/* ---------- values of the finest level, taken from the caller's order ---------- */
typedef struct {
  Amg *m;
  int l;
  const double *a, *d;
  double *mx;
} FillA;
static void load_task(void *a_, int b, int t) {
  (void)t;
  FillA *a = a_;
  const Plan *P = a->m->P;
  Level *f = &a->m->L[0];
  const Pat *A = f->A;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  double *V = f->V, mx = 0;
  for (int k = A->pl[r0]; k < A->pl[r1]; k++) V[k] = a->a[P->kl[k]];
  V += f->nl;
  for (int k = A->pu[r0]; k < A->pu[r1]; k++) V[k] = a->a[P->ku[k]];
  V += f->nu;
  for (int k = A->po[A->os[b]]; k < A->po[A->os[b + 1]]; k++) V[k] = a->a[P->ko[k]];
  for (int r = r0; r < r1; r++) {
    const double v = f->D[r] = a->d[P->ord[r]];
    if (fabs(v) > mx) mx = fabs(v);
  }
  a->mx[b] = mx;
}
static void single_task(void *a_, int b, int t) {
  (void)t;
  FillA *a = a_;
  Level *f = &a->m->L[a->l];
  const Pat *A = f->A;
  const double s = a->m->ms;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  int at = 0;
  for (int k = A->pl[r0]; k < A->pl[r1]; k++) f->v[k] = (real)(f->V[k] * s);
  at += f->nl;
  for (int k = at + A->pu[r0]; k < at + A->pu[r1]; k++) f->v[k] = (real)(f->V[k] * s);
  at += f->nu;
  for (int k = at + A->po[A->os[b]]; k < at + A->po[A->os[b + 1]]; k++) f->v[k] = (real)(f->V[k] * s);
  for (int r = r0; r < r1; r++) {
    const double d = f->D[r] * s;
    f->d[r] = (real)d;
    f->di[r] = (real)(d != 0 ? 1 / d : 0);
  }
}

/* ---------- pairing ---------- */
typedef struct {
  Amg *m;
  int l;
  int *n2, *mem, *mp;
  int *cnt[4]; /* L, U, O entries and O rows of every coarse block */
  int fill;
} PairA;
/* join each row with the neighbour it depends on most; off is the strongest link that leaves the block and therefore cannot be used */
static int pair(int n, const int *ia, const int *ja, const double *a, const double *off, int *g) {
  int nc = 0;
  for (int i = 0; i < n; i++) g[i] = -1;
  for (int i = 0; i < n; i++) {
    if (g[i] >= 0) continue;
    int b = -1, b2 = -1;
    double m = 0, m2 = 0;
    for (int k = ia[i]; k < ia[i + 1]; k++) {
      const double v = -a[k];
      const int j = ja[k];
      if (g[j] < 0) {
        if (v > m) {
          m = v;
          b = j;
        }
      } else if (v > m2) {
        m2 = v;
        b2 = j;
      }
    }
    const double far = 0.25 * off[i];
    if (b >= 0 && m >= 0.25 * m2 && m >= far) g[i] = g[b] = nc++;
    else if (b2 >= 0 && m2 >= far) g[i] = g[b2];
    else if (b >= 0 && m >= far) g[i] = g[b] = nc++;
    else g[i] = nc++;
  }
  return nc;
}
static void pair_task(void *a_, int b, int t) {
  PairA *a = a_;
  Level *f = &a->m->L[a->l];
  const Pat *A = f->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0, nz = A->pl[r0 + n] - A->pl[r0] + A->pu[r0 + n] - A->pu[r0];
  char *w = scratch(t, sizeof(int) * (size_t)(5 * n + 8 + 2 * nz) + sizeof(double) * (size_t)(2 * nz + 2 * n) + 256);
  double *v = (double *)w, *v1 = v + nz, *off = v1 + nz, *off1 = off + n;
  int *ia = (int *)(off1 + n), *ja = ia + n + 1, *g1 = ja + nz, *g2 = g1 + n, *mark = g2 + n, *i1 = mark + n, *j1 = i1 + n + 1;
  int q = 0;
  for (int i = 0; i < n; i++) {
    ia[i] = q;
    off[i] = 0;
    for (int k = A->pl[r0 + i]; k < A->pl[r0 + i + 1]; k++) {
      ja[q] = A->jl[k];
      v[q++] = f->V[k];
    }
    for (int k = A->pu[r0 + i]; k < A->pu[r0 + i + 1]; k++) {
      ja[q] = A->ju[k];
      v[q++] = f->V[f->nl + k];
    }
  }
  ia[n] = q;
  for (int e = A->os[b]; e < A->os[b + 1]; e++)
    for (int k = A->po[e]; k < A->po[e + 1]; k++)
      if (A->jo[k] != A->ro[e]) off[A->ro[e] - r0] = dmax(off[A->ro[e] - r0], -f->V[f->nl + f->nu + k]);
  const int n1 = pair(n, ia, ja, v, off, g1);
  /* links between the pairs, then pair them once more */
  int *first = f->agg + r0; /* borrowed: next member of the same pair */
  for (int i = 0; i < n1; i++) mark[i] = -1;
  for (int i = n - 1; i >= 0; i--) {
    first[i] = mark[g1[i]];
    mark[g1[i]] = i;
  }
  int *head = g2;
  memcpy(head, mark, sizeof(int) * (size_t)n1);
  for (int i = 0; i < n1; i++) mark[i] = -1;
  q = 0;
  for (int c = 0; c < n1; c++) {
    const int st = q;
    i1[c] = q;
    off1[c] = 0;
    for (int i = head[c]; i >= 0; i = first[i]) {
      off1[c] = dmax(off1[c], off[i]);
      for (int k = ia[i]; k < ia[i + 1]; k++) {
        const int e = g1[ja[k]];
        if (e == c) continue;
        if (mark[e] < st) {
          mark[e] = q;
          j1[q] = e;
          v1[q++] = 0;
        }
        v1[mark[e]] += v[k];
      }
    }
  }
  i1[n1] = q;
  a->n2[b + 1] = pair(n1, i1, j1, v1, off1, g2);
  for (int i = 0; i < n; i++) f->agg[r0 + i] = g2[g1[i]];
}
/* number the groups across blocks and list their members */
static void member_task(void *a_, int b, int t) {
  (void)t;
  PairA *a = a_;
  Level *f = &a->m->L[a->l];
  const int r0 = f->A->bs[b], r1 = f->A->bs[b + 1], c0 = f->cs[b], nc = f->cs[b + 1] - c0;
  int *p = a->mp + c0;
  for (int i = 0; i < nc; i++) p[i] = 0;
  for (int r = r0; r < r1; r++) p[f->agg[r]]++;
  for (int i = 0, s = r0; i < nc; i++) {
    const int k = p[i];
    p[i] = s;
    s += k;
  }
  for (int r = r0; r < r1; r++) a->mem[p[f->agg[r]]++] = r;
  for (int i = nc - 1; i > 0; i--) p[i] = p[i - 1];
  if (nc) p[0] = r0;
  for (int r = r0; r < r1; r++) f->agg[r] += c0;
}
/* pattern of the coarse matrix; first pass counts, second fills */
static void coarse_task(void *a_, int B, int t) {
  PairA *a = a_;
  Level *f = &a->m->L[a->l], *c = f + 1;
  const Pat *A = f->A;
  Pat *C = &c->own;
  const int c0 = f->cs[B * f->merge], c1 = f->cs[(B + 1) * f->merge], m = c1 - c0, b1 = (B + 1) * f->merge;
  /* where a column of this row was put; places in L and in U grow separately, so each has its own marks */
  int *mark = scratch(t, sizeof(int) * 2 * ((size_t)m + 4096)), *up = mark + m, *far = up + m, *farAt = far + 4096;
  for (int i = 0; i < 2 * m; i++) mark[i] = -1;
  int l = 0, u = 0, o = 0, q = 0;
  if (a->fill) {
    l = a->cnt[0][B];
    u = a->cnt[1][B];
    o = a->cnt[2][B];
    q = a->cnt[3][B];
  }
  int b = B * f->merge, e = A->os[b];
  /* fine rows of one coarse row all sit in the same fine block, whose O rows are in ascending order: find them by search */
  for (int I = c0; I < c1; I++) {
    const int stamp = I - c0;
    int nf = 0;
    const int o0 = o;
    while (b < b1 && I >= f->cs[b + 1]) e = A->os[++b];
    if (a->fill) {
      C->pl[I] = l;
      C->pu[I] = u;
    }
    const int lst = l, ust = u;
    for (int s = a->mp[I]; s < (I + 1 < f->cs[b + 1] ? a->mp[I + 1] : A->bs[b + 1]); s++) {
      const int r = a->mem[s];
      for (int part = 0; part < 2; part++) {
        const int *pp = part ? A->pu : A->pl, base = part ? f->nl : 0;
        const uint16_t *jj = part ? A->ju : A->jl;
        for (int k = pp[r]; k < pp[r + 1]; k++) {
          const int J = f->agg[A->bs[b] + jj[k]], j = J - c0;
          if (J == I) {
            if (a->fill) f->dest[base + k] = -1;
            continue;
          }
          if (!a->fill) {
            if (mark[j] != stamp) {
              mark[j] = stamp;
              if (J < I) l++;
              else u++;
            }
          } else {
            /* anything below the start of this row is from an earlier one */
            if (J < I) {
              if (mark[j] < lst) {
                C->jl[l] = (uint16_t)j;
                mark[j] = l++;
              }
              f->dest[base + k] = mark[j];
            } else {
              if (up[j] < ust) {
                C->ju[u] = (uint16_t)j;
                up[j] = u++;
              }
              f->dest[base + k] = c->nl + up[j];
            }
          }
        }
      }
      int lo = e, hi = A->os[b + 1];
      while (lo < hi) {
        const int mid = (lo + hi) / 2;
        if (A->ro[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      if (lo >= A->os[b + 1] || A->ro[lo] != r) continue;
      for (int k = A->po[lo]; k < A->po[lo + 1]; k++) {
        const int J = f->agg[A->jo[k]], at = f->nl + f->nu + k;
        if (J == I) {
          if (a->fill) f->dest[at] = -1;
          continue;
        }
        if (J >= c0 && J < c1) { /* another block of the finer level that now belongs to the same one */
          const int j = J - c0;
          if (!a->fill) {
            if (mark[j] != stamp) {
              mark[j] = stamp;
              if (J < I) l++;
              else u++;
            }
          } else if (J < I) {
            if (mark[j] < lst) {
              C->jl[l] = (uint16_t)j;
              mark[j] = l++;
            }
            f->dest[at] = mark[j];
          } else {
            if (up[j] < ust) {
              C->ju[u] = (uint16_t)j;
              up[j] = u++;
            }
            f->dest[at] = c->nl + up[j];
          }
        } else {
          int w = 0;
          while (w < nf && far[w] != J) w++;
          if (w == nf) {
            if (nf < 4096) {
              far[nf] = J;
              farAt[nf++] = o;
            }
            if (a->fill) C->jo[o] = J;
            o++;
          }
          if (a->fill) f->dest[at] = c->nl + c->nu + (w < 4096 ? farAt[w] : o - 1);
        }
      }
    }
    if (o > o0) {
      if (a->fill) {
        C->ro[q] = I;
        C->po[q] = o0;
      }
      q++;
    }
  }
  if (!a->fill) {
    a->cnt[0][B + 1] = l;
    a->cnt[1][B + 1] = u;
    a->cnt[2][B + 1] = o;
    a->cnt[3][B + 1] = q;
  }
}
/* sums of the fine entries: the coarse matrix for given aggregates */
static void sum_task(void *a_, int B, int t) {
  (void)t;
  FillA *a = a_;
  Level *f = &a->m->L[a->l], *c = f + 1;
  const Pat *A = f->A, *C = c->A;
  const int b0 = B * f->merge, b1 = b0 + f->merge, r0 = A->bs[b0], r1 = A->bs[b1], c0 = C->bs[B], c1 = C->bs[B + 1];
  double *V = c->V, *D = c->D;
  for (int k = C->pl[c0]; k < C->pl[c1]; k++) V[k] = 0;
  for (int k = c->nl + C->pu[c0]; k < c->nl + C->pu[c1]; k++) V[k] = 0;
  for (int k = c->nl + c->nu + C->po[C->os[B]]; k < c->nl + c->nu + C->po[C->os[B + 1]]; k++) V[k] = 0;
  for (int i = c0; i < c1; i++) D[i] = 0;
  const int *g = f->agg, *to = f->dest;
  for (int r = r0; r < r1; r++) {
    const int I = g[r];
    double s = f->D[r];
    for (int k = A->pl[r]; k < A->pl[r + 1]; k++) {
      if (to[k] < 0) s += f->V[k];
      else V[to[k]] += f->V[k];
    }
    for (int k = f->nl + A->pu[r]; k < f->nl + A->pu[r + 1]; k++) {
      if (to[k] < 0) s += f->V[k];
      else V[to[k]] += f->V[k];
    }
    D[I] += s;
  }
  for (int e = A->os[b0]; e < A->os[b1]; e++) {
    const int I = g[A->ro[e]];
    for (int k = f->nl + f->nu + A->po[e]; k < f->nl + f->nu + A->po[e + 1]; k++) {
      if (to[k] < 0) D[I] += f->V[k];
      else V[to[k]] += f->V[k];
    }
  }
}
static int coarsen(Amg *m, int l) {
  Level *f = &m->L[l], *c = f + 1;
  const Pat *A = f->A;
  const int n = A->n, nB = A->nB, small = n < SMALL;
  f->agg = alloc64(sizeof(int) * (size_t)n);
  f->cs = alloc64(sizeof(int) * (size_t)(nB + 1));
  PairA a = {m, l, f->cs, 0, 0, {0, 0, 0, 0}, 0};
  f->cs[0] = 0;
  run(nB, small, pair_task, &a);
  for (int b = 0; b < nB; b++) f->cs[b + 1] += f->cs[b];
  const int nc = f->cs[nB];
  if (nc > 0.9 * n) {
    free64(f->agg);
    free64(f->cs);
    f->agg = f->cs = 0;
    return 0;
  }
  a.mem = malloc(sizeof(int) * (size_t)n);
  a.mp = malloc(sizeof(int) * (size_t)(nc + 1));
  a.mp[nc] = n;
  run(nB, small, member_task, &a);
  int nBc = nB;
  while (nBc > 1 && (nc / nBc < 384 || nc < SMALL)) nBc /= 2;
  f->merge = nB / nBc;
  Pat *C = &c->own;
  c->A = C;
  C->n = nc;
  C->nB = nBc;
  C->bs = alloc64(sizeof(int) * (size_t)(nBc + 1));
  for (int b = 0; b <= nBc; b++) C->bs[b] = f->cs[b * f->merge];
  for (int b = 0; b < nBc; b++) C->maxb = imax(C->maxb, C->bs[b + 1] - C->bs[b]);
  int *cnt = calloc((size_t)(nBc + 1) * 4, sizeof(int));
  for (int q = 0; q < 4; q++) a.cnt[q] = cnt + q * (nBc + 1);
  const int cs = nc < SMALL || nBc == 1;
  run(nBc, cs, coarse_task, &a);
  for (int q = 0; q < 4; q++)
    for (int b = 0; b < nBc; b++) a.cnt[q][b + 1] += a.cnt[q][b];
  c->nl = a.cnt[0][nBc];
  c->nu = a.cnt[1][nBc];
  c->no = a.cnt[2][nBc];
  C->nO = a.cnt[3][nBc];
  const size_t nz = (size_t)c->nl + c->nu + c->no;
  C->pl = alloc64(sizeof(int) * (size_t)(nc + 1));
  C->pu = alloc64(sizeof(int) * (size_t)(nc + 1));
  C->jl = alloc64(sizeof(uint16_t) * (size_t)(c->nl + 1));
  C->ju = alloc64(sizeof(uint16_t) * (size_t)(c->nu + 1));
  C->os = alloc64(sizeof(int) * (size_t)(nBc + 1));
  C->ro = alloc64(sizeof(int) * (size_t)(C->nO + 1));
  C->po = alloc64(sizeof(int) * (size_t)(C->nO + 1));
  C->jo = alloc64(sizeof(int) * (size_t)(c->no + 1));
  memcpy(C->os, a.cnt[3], sizeof(int) * (size_t)(nBc + 1));
  C->pl[nc] = c->nl;
  C->pu[nc] = c->nu;
  C->po[C->nO] = c->no;
  f->dest = alloc64(sizeof(int) * ((size_t)f->nl + f->nu + f->no + 1));
  c->V = alloc64(sizeof(double) * (nz + 1));
  c->D = alloc64(sizeof(double) * (size_t)nc);
  a.fill = 1;
  run(nBc, cs, coarse_task, &a);
  free(cnt);
  free(a.mem);
  free(a.mp);
  return 1;
}
static void level_vectors(Amg *m, int l) {
  Level *f = &m->L[l];
  const size_t n = (size_t)f->A->n + 8, nz = (size_t)f->nl + f->nu + f->no + 8;
  f->v = alloc64(sizeof(real) * nz);
  f->d = alloc64(sizeof(real) * n);
  f->di = alloc64(sizeof(real) * n);
  f->x = alloc64(sizeof(real) * n);
  f->z = alloc64(sizeof(real) * n);
  f->b = alloc64(sizeof(real) * n);
  memset(f->x, 0, sizeof(real) * n);
  memset(f->z, 0, sizeof(real) * n);
  memset(f->b, 0, sizeof(real) * n);
  if (l && l <= 6) {
    f->c1 = alloc64(sizeof(real) * n);
    f->v1 = alloc64(sizeof(real) * n);
  }
}

/* amgNew(plan) */
static void k_amgNew(Call *c) {
  Plan *P = (Plan *)c->h;
  Amg *m = calloc(1, sizeof *m);
  m->P = P;
  m->o = (Obj){2, P->n, P->o.nnz, 0, 0, 0, amg_drop, sizeof *m};
  Level *f = &m->L[0];
  f->A = &P->A;
  f->nl = P->A.pl[P->n];
  f->nu = P->A.pu[P->n];
  f->no = P->A.po[P->A.nO];
  m->nL = 1;
  c->made = &m->o;
}
/* amgSetup(h, a, d, q: [rebuild, levels that take a Krylov step]) */
static void k_amgSetup(Call *c) {
  Amg *m = (Amg *)c->h;
  Level *f = &m->L[0];
  const int n = m->P->n, nB = f->A->nB;
  m->krylov = c->nq > 1 ? (int)c->q[1] : 2;
  if (!f->V) {
    f->V = alloc64(sizeof(double) * ((size_t)f->nl + f->nu + f->no + 1));
    f->D = alloc64(sizeof(double) * (size_t)n);
    level_vectors(m, 0);
    m->s1 = alloc64(sizeof(double) * (size_t)(nB + 1));
    m->s2 = alloc64(sizeof(double) * (size_t)(nB + 1));
    m->s3 = alloc64(sizeof(double) * (size_t)(nB + 1));
  }
  FillA a = {m, 0, c->p[0], c->p[1], m->s1};
  par(nB, load_task, &a);
  double mx = 0;
  for (int b = 0; b < nB; b++) mx = dmax(mx, m->s1[b]);
  m->ms = mx > 0 && mx < 1e300 ? 1 / mx : 1;
  if (c->q[0] != 0 || !m->ready) {
    for (int l = 1; l < 16; l++) level_drop(&m->L[l]);
    free64(f->agg);
    free64(f->cs);
    free64(f->dest);
    f->agg = f->cs = f->dest = 0;
    m->nL = 1;
    m->o.bytes = sizeof *m + (sizeof(double) + sizeof(real)) * ((size_t)f->nl + f->nu + f->no) + (size_t)n * (sizeof(double) * 8 + 6 * sizeof(real));
    for (int l = 0; l < 14 && m->L[l].A->n > 24; l++) {
      if (!coarsen(m, l)) break;
      level_vectors(m, l + 1);
      const Level *q = &m->L[l], *p = q + 1;
      m->o.bytes += (sizeof(double) + sizeof(real) + 3) * ((size_t)p->nl + p->nu + p->no) + sizeof(int) * ((size_t)q->nl + q->nu + q->no) +
                    (size_t)p->A->n * (sizeof(double) + 6 * sizeof(real) + 12);
      m->nL = l + 2;
      FillA s = {.m = m, .l = l};
      run(p->A->nB, p->A->n < SMALL, sum_task, &s);
    }
    m->ready = 1;
  } else
    for (int l = 0; l + 1 < m->nL; l++) {
      FillA s = {.m = m, .l = l};
      run(m->L[l + 1].A->nB, m->L[l + 1].A->n < SMALL, sum_task, &s);
    }
  for (int l = 0; l < m->nL; l++) {
    FillA s = {.m = m, .l = l};
    run(m->L[l].A->nB, m->L[l].A->n < SMALL, single_task, &s);
  }
}

/* ---------- one cycle ---------- */
typedef struct {
  Amg *m;
  int l;
  real w;
  double *nu, *de;
} CycA;
/* double sweep from zero, then the residual of the block goes to the coarse level */
static void pre_task(void *a_, int b, int t) {
  const CycA *a = a_;
  const Amg *m = a->m;
  const Level *f = &m->L[a->l], *c = f + 1;
  const Pat *A = f->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0;
  const int *RESTRICT pl = A->pl + r0, *RESTRICT pu = A->pu + r0;
  const uint16_t *RESTRICT jl = A->jl, *RESTRICT ju = A->ju;
  const real *RESTRICT vl = f->v, *RESTRICT vu = f->v + f->nl, *RESTRICT di = f->di + r0;
  real *RESTRICT x = f->x + r0, *RESTRICT y = scratch(t, sizeof(real) * (size_t)(n + 8)), *RESTRICT rhs = f->b + r0;
  if (!a->l) {
    const double *r = m->r + r0, s = m->rs;
    for (int i = 0; i < n; i++) rhs[i] = (real)(r[i] * s);
  }
  for (int i = 0; i < n; i++) {
    real s = rhs[i];
    for (int k = pl[i]; k < pl[i + 1]; k++) s -= vl[k] * y[jl[k]];
    y[i] = s * di[i];
  }
  for (int i = n - 1; i >= 0; i--) {
    real s = 0;
    for (int k = pu[i]; k < pu[i + 1]; k++) s += vu[k] * x[ju[k]];
    x[i] = y[i] - s * di[i];
  }
  real *RESTRICT cb = c->b;
  for (int i = f->cs[b]; i < f->cs[b + 1]; i++) cb[i] = 0;
  const int *RESTRICT g = f->agg + r0;
  for (int i = 0; i < n; i++) y[i] -= x[i];
  for (int i = 0; i < n; i++) {
    real s = 0;
    for (int k = pl[i]; k < pl[i + 1]; k++) s += vl[k] * y[jl[k]];
    cb[g[i]] += s;
  }
}
static void off_task(void *a_, int b, int t) {
  (void)t;
  const CycA *a = a_;
  const Level *f = &a->m->L[a->l];
  const Pat *A = f->A;
  const real *vo = f->v + f->nl + f->nu, *x = f->x;
  real *cb = f[1].b;
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    real s = 0;
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
    cb[f->agg[A->ro[e]]] -= s;
  }
}
/* the part of x.Ax that links blocks; the rest was summed during the last sweep */
static void scale_task(void *a_, int b, int t) {
  (void)t;
  const CycA *a = a_;
  const Level *f = &a->m->L[a->l];
  const Pat *A = f->A;
  const real *vo = f->v + f->nl + f->nu, *x = f->x;
  double d = 0;
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    real s = 0;
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
    d += (double)x[A->ro[e]] * s;
  }
  a->de[b] += d;
}
/* adds w times the coarse correction, then a double sweep from there, written to z so that other blocks still read the old values */
static void post_task(void *a_, int b, int t) {
  const CycA *a = a_;
  const Amg *m = a->m;
  const Level *f = &m->L[a->l];
  const Pat *A = f->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0;
  const int *RESTRICT pl = A->pl + r0, *RESTRICT pu = A->pu + r0;
  const uint16_t *RESTRICT jl = A->jl, *RESTRICT ju = A->ju;
  const real *RESTRICT vl = f->v, *RESTRICT vu = f->v + f->nl, *RESTRICT vo = vu + f->nu, *RESTRICT di = f->di + r0, *RESTRICT X = f->x, *RESTRICT cx = f[1].x, w = a->w;
  const int *RESTRICT g = f->agg;
  real *RESTRICT y = scratch(t, sizeof(real) * (size_t)(4 * n + 32)), *RESTRICT s1 = y + n + 8, *RESTRICT s0 = s1 + n + 8, *RESTRICT x = s0 + n + 8, *RESTRICT z = f->z + r0;
  memcpy(s0, f->b + r0, sizeof(real) * (size_t)n);
  for (int i = 0; i < n; i++) x[i] = X[r0 + i] + w * cx[g[r0 + i]];
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    real s = 0;
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * (X[A->jo[k]] + w * cx[g[A->jo[k]]]);
    s0[A->ro[e] - r0] -= s;
  }
  for (int i = 0; i < n; i++) {
    real s = s0[i], u = 0;
    for (int k = pl[i]; k < pl[i + 1]; k++) s -= vl[k] * y[jl[k]];
    for (int k = pu[i]; k < pu[i + 1]; k++) u += vu[k] * x[ju[k]];
    s1[i] = s;
    y[i] = (s - u) * di[i];
  }
  for (int i = n - 1; i >= 0; i--) {
    real s = s1[i];
    for (int k = pu[i]; k < pu[i + 1]; k++) s -= vu[k] * z[ju[k]];
    z[i] = s * di[i];
  }
  double nu = 0, de = 0;
  if (a->l) {
    const real *RESTRICT rhs = f->b + r0;
    for (int i = 0; i < n; i++) y[i] = z[i] - y[i];
    for (int i = 0; i < n; i++) {
      real s = s0[i];
      for (int k = pl[i]; k < pl[i + 1]; k++) s += vl[k] * y[jl[k]];
      nu += (double)z[i] * rhs[i];
      de += (double)z[i] * s;
    }
  } else {
    const double *RESTRICT r = m->r + r0, *RESTRICT q = m->q ? m->q + r0 : 0;
    for (int i = 0; i < n; i++) nu += r[i] * z[i];
    if (q)
      for (int i = 0; i < n; i++) de += q[i] * z[i];
  }
  a->nu[b] = nu;
  a->de[b] = de;
}
/* the coarsest level: enough plain sweeps to be as good as solved */
static void last_task(void *a_, int b, int t) {
  (void)b;
  (void)t;
  const CycA *a = a_;
  const Level *f = &a->m->L[a->l];
  const Pat *A = f->A;
  const int n = A->n;
  const real *vl = f->v, *vu = f->v + f->nl, *vo = vu + f->nu;
  real *x = f->x;
  if (!a->l) {
    const double *r = a->m->r, s = a->m->rs;
    for (int i = 0; i < n; i++) f->b[i] = (real)(r[i] * s);
  }
  for (int i = 0; i < n; i++) x[i] = 0;
  for (int it = 0; it < 24; it++) {
    const int back = it & 1;
    for (int B = back ? A->nB - 1 : 0; B >= 0 && B < A->nB; B += back ? -1 : 1) {
      const int r0 = A->bs[B], r1 = A->bs[B + 1];
      int e = back ? A->os[B + 1] - 1 : A->os[B];
      for (int q = r0; q < r1; q++) {
        const int i = back ? r0 + r1 - 1 - q : q;
        real s = f->b[i];
        for (int k = A->pl[i]; k < A->pl[i + 1]; k++) s -= vl[k] * x[r0 + A->jl[k]];
        for (int k = A->pu[i]; k < A->pu[i + 1]; k++) s -= vu[k] * x[r0 + A->ju[k]];
        if (e >= A->os[B] && e < A->os[B + 1] && A->ro[e] == i) {
          for (int k = A->po[e]; k < A->po[e + 1]; k++) s -= vo[k] * x[A->jo[k]];
          e += back ? -1 : 1;
        }
        x[i] = s * f->di[i];
      }
    }
  }
  /* products the caller may want */
  double nu = 0, de = 0;
  if (a->l) {
    for (int B = 0; B < A->nB; B++) {
      int e = A->os[B];
      const int r0 = A->bs[B];
      for (int i = r0; i < A->bs[B + 1]; i++) {
        real s = f->d[i] * x[i];
        for (int k = A->pl[i]; k < A->pl[i + 1]; k++) s += vl[k] * x[r0 + A->jl[k]];
        for (int k = A->pu[i]; k < A->pu[i + 1]; k++) s += vu[k] * x[r0 + A->ju[k]];
        if (e < A->os[B + 1] && A->ro[e] == i) {
          for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
          e++;
        }
        nu += (double)x[i] * f->b[i];
        de += (double)x[i] * s;
      }
    }
  } else
    for (int i = 0; i < n; i++) {
      nu += a->m->r[i] * x[i];
      if (a->m->q) de += a->m->q[i] * x[i];
    }
  a->nu[0] = nu;
  a->de[0] = de;
}
/* v = A x on one level; s1 = x.v, s2 = y.v if y is given (y = the first image), three = x.b */
typedef struct {
  Level *f;
  const real *x, *y;
  real *v;
  double *s1, *s2, *s3;
  real t1, t2;
  int step;
} KryA;
static void kry_task(void *a_, int b, int t) {
  (void)t;
  const KryA *a = a_;
  Level *f = a->f;
  const Pat *A = f->A;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  double p = 0, q = 0, u = 0;
  if (a->step == 0) { /* v = A x, sums x.v, y.x, b.x */
    const real *RESTRICT vl = f->v, *RESTRICT vu = vl + f->nl, *RESTRICT vo = vu + f->nu, *RESTRICT x = a->x;
    real *RESTRICT v = a->v;
    for (int i = r0; i < r1; i++) {
      real s = f->d[i] * x[i];
      for (int k = A->pl[i]; k < A->pl[i + 1]; k++) s += vl[k] * x[r0 + A->jl[k]];
      for (int k = A->pu[i]; k < A->pu[i + 1]; k++) s += vu[k] * x[r0 + A->ju[k]];
      v[i] = s;
    }
    for (int e = A->os[b]; e < A->os[b + 1]; e++) {
      real s = 0;
      for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
      v[A->ro[e]] += s;
    }
    for (int i = r0; i < r1; i++) {
      p += (double)x[i] * v[i];
      u += (double)x[i] * f->b[i];
    }
    if (a->y)
      for (int i = r0; i < r1; i++) q += (double)x[i] * a->y[i];
  } else if (a->step == 1) { /* keep the first direction, b -= t1 v1; sums |b|^2 after and before */
    for (int i = r0; i < r1; i++) {
      const real o = f->b[i], n = o - a->t1 * f->v1[i];
      f->c1[i] = f->x[i];
      f->b[i] = n;
      p += (double)n * n;
      q += (double)o * o;
    }
  } else if (a->step == 2) { /* x = t1 c1 + t2 x */
    for (int i = r0; i < r1; i++) f->x[i] = a->t1 * f->c1[i] + a->t2 * f->x[i];
  } else
    for (int i = r0; i < r1; i++) f->x[i] = a->t1 * f->x[i];
  a->s1[b] = p;
  a->s2[b] = q;
  a->s3[b] = u;
}
static void cycle(Amg *m, int l, double *nu, double *de);
/* two steps of flexible conjugate gradients on level l, each preconditioned by one cycle (Notay's K-cycle). The result is already scaled. */
static void krylov(Amg *m, int l) {
  Level *f = &m->L[l];
  const int nB = f->A->nB, small = f->A->n < SMALL;
  double nu, de;
  cycle(m, l, &nu, &de);
  KryA a = {.f = f, .x = f->x, .v = f->v1, .s1 = m->s1, .s2 = m->s2, .s3 = m->s3};
  run(nB, small, kry_task, &a);
  const double rho1 = total(m->s1, nB), al1 = total(m->s3, nB);
  if (!(rho1 > 0) || !(al1 > 0)) return;
  a.step = 1;
  a.t1 = (real)(al1 / rho1);
  run(nB, small, kry_task, &a);
  if (total(m->s1, nB) <= 0.0625 * total(m->s2, nB)) {
    a.step = 3;
    run(nB, small, kry_task, &a);
    return;
  }
  cycle(m, l, &nu, &de);
  a.step = 0;
  a.x = f->x;
  a.y = f->v1;
  a.v = f->z;
  run(nB, small, kry_task, &a);
  const double be = total(m->s1, nB), ga_ = total(m->s2, nB), al2 = total(m->s3, nB), rho2 = be - ga_ * ga_ / rho1;
  if (!(rho2 > 0)) {
    a.t1 = (real)(al1 / rho1);
    a.t2 = 0;
  } else {
    a.t1 = (real)(al1 / rho1 - ga_ * al2 / (rho1 * rho2));
    a.t2 = (real)(al2 / rho2);
  }
  a.step = 2;
  run(nB, small, kry_task, &a);
}
/* returns x.b and x.Ax (or, on the finest level, r.x and q.x) of the result */
static void cycle(Amg *m, int l, double *nu, double *de) {
  Level *f = &m->L[l];
  const int nB = f->A->nB, small = f->A->n < SMALL;
  CycA a = {m, l, 0, m->s1, m->s2};
  if (l == m->nL - 1) {
    run(1, 1, last_task, &a);
    *nu = m->s1[0];
    *de = m->s2[0];
    return;
  }
  run(nB, small, pre_task, &a);
  if (f->A->nO) run(nB, small, off_task, &a);
  if (l < m->krylov && l + 1 < m->nL - 1) {
    krylov(m, l + 1);
    a.w = 1;
  } else {
    double cn, cd;
    cycle(m, l + 1, &cn, &cd);
    a.w = (real)(cd > 0 && cn > 0 ? dmin(3, cn / cd) : 1);
  }
  run(nB, small, post_task, &a);
  real *t = f->x;
  f->x = f->z;
  f->z = t;
  if (l && f->A->nO) run(nB, small, scale_task, &a);
  *nu = total(m->s1, nB);
  *de = total(m->s2, nB);
}

/* ---------- the solvers around it, in double precision ---------- */
typedef struct {
  Amg *m;
  const double *A, *B, *C;
  const real *F;
  double *X, *Y, *Z;
  double c1, c2;
  double *s1, *s2;
  int flag;
} VecA;
/* X = caller's A in block order; s1 tells whether anything is not zero */
static void in_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const int *o = a->m->P->ord, r1 = a->m->P->A.bs[b + 1];
  double any = 0;
  for (int i = a->m->P->A.bs[b]; i < r1; i++) {
    a->X[i] = a->A[o[i]];
    if (a->X[i] != 0) any = 1;
  }
  a->s1[b] = any;
}
static void out_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const int *o = a->m->P->ord, r1 = a->m->P->A.bs[b + 1];
  for (int i = a->m->P->A.bs[b]; i < r1; i++) a->X[o[i]] = a->A[i];
}
/* X = B - A x, with x in A (or zero when A is null) and B in the caller's order, copied to Y if given; s1 = |X|^2 */
static void resid_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const Level *f = &a->m->L[0];
  const Pat *A = f->A;
  const int *o = a->m->P->ord, r0 = A->bs[b], r1 = A->bs[b + 1];
  const double *vl = f->V, *vu = vl + f->nl, *vo = vu + f->nu, *x = a->A;
  double *RESTRICT r = a->X, n = 0;
  if (!x) {
    for (int i = r0; i < r1; i++) r[i] = a->B[o[i]];
  } else {
    for (int i = r0; i < r1; i++) {
      double s = f->D[i] * x[i];
      for (int k = A->pl[i]; k < A->pl[i + 1]; k++) s += vl[k] * x[r0 + A->jl[k]];
      for (int k = A->pu[i]; k < A->pu[i + 1]; k++) s += vu[k] * x[r0 + A->ju[k]];
      r[i] = a->B[o[i]] - s;
    }
    for (int e = A->os[b]; e < A->os[b + 1]; e++) {
      double s = 0;
      for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
      r[A->ro[e]] -= s;
    }
  }
  for (int i = r0; i < r1; i++) n += r[i] * r[i];
  if (a->Y) memcpy(a->Y + r0, r + r0, sizeof(double) * (size_t)(r1 - r0));
  a->s1[b] = n;
}
/* p' = c1 z + c2 p (p null: none yet) and q = A p' in one go: a block works out for itself what its neighbours' p' will be. s1 = p'.q */
static void dir_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const Level *f = &a->m->L[0];
  const Pat *A = f->A;
  const int r0 = A->bs[b], n = A->bs[b + 1] - r0;
  const double *vl = f->V, *vu = vl + f->nl, *vo = vu + f->nu, c1 = a->c1, c2 = a->c2;
  const real *F = a->F;
  const double *RESTRICT o = a->A;
  double *RESTRICT p = a->X + r0, *RESTRICT q = a->Y + r0, s2 = 0;
  if (o)
    for (int i = 0; i < n; i++) p[i] = c1 * F[r0 + i] + c2 * o[r0 + i];
  else
    for (int i = 0; i < n; i++) p[i] = c1 * F[r0 + i];
  for (int i = 0; i < n; i++) {
    double s = f->D[r0 + i] * p[i];
    for (int k = A->pl[r0 + i]; k < A->pl[r0 + i + 1]; k++) s += vl[k] * p[A->jl[k]];
    for (int k = A->pu[r0 + i]; k < A->pu[r0 + i + 1]; k++) s += vu[k] * p[A->ju[k]];
    q[i] = s;
  }
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    double s = 0;
    if (o)
      for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * (c1 * F[A->jo[k]] + c2 * o[A->jo[k]]);
    else
      for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * (c1 * F[A->jo[k]]);
    q[A->ro[e] - r0] += s;
  }
  for (int i = 0; i < n; i++) s2 += p[i] * q[i];
  a->s1[b] = s2;
}
/* X += c1 A, Y -= c1 B; s1 = |Y|^2 */
static void step_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const int r1 = a->m->P->A.bs[b + 1];
  const double c = a->c1, *RESTRICT p = a->A, *RESTRICT q = a->B;
  double *RESTRICT x = a->X, *RESTRICT r = a->Y, s = 0;
  for (int i = a->m->P->A.bs[b]; i < r1; i++) {
    x[i] += c * p[i];
    r[i] -= c * q[i];
    s += r[i] * r[i];
  }
  a->s1[b] = s;
}
/* X = c1 (matrix times F); s1 = B.X, s2 = X.X */
static void mulf_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const Level *f = &a->m->L[0];
  const Pat *A = f->A;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  const double *vl = f->V, *vu = vl + f->nl, *vo = vu + f->nu, *RESTRICT B = a->B;
  const real *RESTRICT x = a->F;
  double *RESTRICT y = a->X, s1 = 0, s2 = 0;
  for (int i = r0; i < r1; i++) {
    double s = f->D[i] * x[i];
    for (int k = A->pl[i]; k < A->pl[i + 1]; k++) s += vl[k] * x[r0 + A->jl[k]];
    for (int k = A->pu[i]; k < A->pu[i + 1]; k++) s += vu[k] * x[r0 + A->ju[k]];
    y[i] = s;
  }
  for (int e = A->os[b]; e < A->os[b + 1]; e++) {
    double s = 0;
    for (int k = A->po[e]; k < A->po[e + 1]; k++) s += vo[k] * x[A->jo[k]];
    y[A->ro[e]] += s;
  }
  for (int i = r0; i < r1; i++) {
    y[i] *= a->c1;
    s1 += B[i] * y[i];
    s2 += y[i] * y[i];
  }
  a->s1[b] = s1;
  a->s2[b] = s2;
}
/* row by row: what BiCGStab does between two products */
static void bi_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const int r0 = a->m->P->A.bs[b], r1 = a->m->P->A.bs[b + 1];
  const double *RESTRICT A = a->A, *RESTRICT B = a->B, *RESTRICT C = a->C, c1 = a->c1, c2 = a->c2;
  const real *RESTRICT F = a->F;
  double *RESTRICT X = a->X, *RESTRICT Y = a->Y, s1 = 0, s2 = 0;
  if (a->flag == 3) memcpy(X + r0, A + r0, sizeof(double) * (size_t)(r1 - r0));
  else if (a->flag == 0) /* p = r + c1 (p - c2 q) */
    for (int i = r0; i < r1; i++) X[i] = A[i] + c1 * (X[i] - c2 * B[i]);
  else if (a->flag == 1) /* s = r - c1 q, x += c2 y */
    for (int i = r0; i < r1; i++) {
      Y[i] = A[i] - c1 * B[i];
      X[i] += c2 * F[i];
    }
  else /* x += c1 z, r = s - c2 t; |r|^2 and r0.r */
    for (int i = r0; i < r1; i++) {
      X[i] += c1 * F[i];
      Y[i] = A[i] - c2 * B[i];
      s1 += Y[i] * Y[i];
      s2 += C[i] * Y[i];
    }
  a->s1[b] = s1;
  a->s2[b] = s2;
}
/* generalised conjugate residuals: drop from z and q what earlier directions already cover, then step */
static void gcr_task(void *a_, int b, int t) {
  (void)t;
  const VecA *a = a_;
  const int r0 = a->m->P->A.bs[b], r1 = a->m->P->A.bs[b + 1];
  const double *RESTRICT A = a->A, *RESTRICT B = a->B, c = a->c1;
  double *RESTRICT X = a->X, *RESTRICT Y = a->Y, s = 0, u = 0;
  if (a->flag == 0) /* z = c F */
    for (int i = r0; i < r1; i++) X[i] = c * a->F[i];
  else if (a->flag == 1) /* s1 = A.B */
    for (int i = r0; i < r1; i++) s += A[i] * B[i];
  else if (a->flag == 2) /* X -= c A, Y -= c B; s1 = Y.Y, s2 = C.Y */
    for (int i = r0; i < r1; i++) {
      X[i] -= c * A[i];
      Y[i] -= c * B[i];
      s += Y[i] * Y[i];
      u += a->C[i] * Y[i];
    }
  a->s1[b] = s;
  a->s2[b] = u;
}
static double *vec(Amg *m, int k) {
  if (!m->w[k]) {
    m->w[k] = alloc64(sizeof(double) * (size_t)(m->P->n + 8));
    memset(m->w[k], 0, sizeof(double) * (size_t)(m->P->n + 8));
  }
  return m->w[k];
}
static int amg_gcr(Amg *m, double *x, const double *B, double tol, int maxIt) {
  enum { K = 8 };
  const int nB = m->P->nB;
  double *r = vec(m, 1), nk[K], *s1 = m->s1, *s2 = m->s2;
  for (int i = 0; i < 2 * K; i++)
    if (!m->g[i]) m->g[i] = alloc64(sizeof(double) * (size_t)(m->P->n + 8));
  VecA a = {.m = m, .A = x, .B = B, .X = r, .s1 = s1, .s2 = s2};
  par(nB, resid_task, &a);
  double rr = total(s1, nB);
  const double n0 = sqrt(rr);
  int it = 0;
  for (; it < maxIt; it++) {
    double *z = m->g[2 * (it % K)], *q = m->g[2 * (it % K) + 1], nu, de;
    m->rs = rr > 0 ? sqrt(m->P->n / rr) : 1;
    m->r = r;
    m->q = 0;
    cycle(m, 0, &nu, &de);
    const double zs = m->ms / m->rs;
    a = (VecA){.m = m, .F = m->L[0].x, .X = z, .c1 = zs, .s1 = s1, .s2 = s2};
    par(nB, gcr_task, &a);
    a = (VecA){.m = m, .F = m->L[0].x, .B = r, .X = q, .c1 = zs, .s1 = s1, .s2 = s2};
    par(nB, mulf_task, &a);
    double rq = total(s1, nB), qq = total(s2, nB);
    for (int k = imax(0, it - K + 1); k < it; k++) {
      const double *zk = m->g[2 * (k % K)], *qk = m->g[2 * (k % K) + 1];
      a = (VecA){.m = m, .A = q, .B = qk, .flag = 1, .s1 = s1, .s2 = s2};
      par(nB, gcr_task, &a);
      a = (VecA){.m = m, .A = zk, .B = qk, .C = r, .X = z, .Y = q, .c1 = total(s1, nB) / nk[k % K], .flag = 2, .s1 = s1, .s2 = s2};
      par(nB, gcr_task, &a);
      qq = total(s1, nB);
      rq = total(s2, nB);
    }
    nk[it % K] = qq;
    if (!(qq > 1e-300)) break;
    a = (VecA){.m = m, .A = z, .B = q, .X = x, .Y = r, .c1 = rq / qq, .s1 = s1, .s2 = s2};
    par(nB, step_task, &a);
    rr = total(s1, nB);
    if (sqrt(rr) < tol * n0) {
      it++;
      break;
    }
  }
  return it;
}
/* amgSolve(h, x, b, q: [tol, maxIt, symmetric] -> [iterations, first residual, last residual]) */
static void k_amgSolve(Call *c) {
  Amg *m = (Amg *)c->h;
  if (!m->ready) {
    c->err = "multigrid solve before setup";
    return;
  }
  const int nB = m->P->nB, n = m->P->n, maxIt = (int)c->q[1], sym = c->q[2] != 0;
  const double tol = c->q[0], *B = c->p[1];
  double *s1 = m->s1, *s2 = m->s2, *x = vec(m, 0), *r = vec(m, 1), *p = vec(m, 2), *q = vec(m, 3), nu, de;
  VecA a = {.m = m, .A = c->p[0], .X = x, .s1 = s1, .s2 = s2};
  par(nB, in_task, &a);
  const int guess = total(s1, nB) != 0;
  a = (VecA){.m = m, .A = guess ? x : 0, .B = B, .X = r, .Y = sym ? 0 : vec(m, 5), .s1 = s1, .s2 = s2};
  par(nB, resid_task, &a);
  double rr = total(s1, nB);
  const double n0 = sqrt(rr);
  c->q[0] = 0;
  c->q[1] = c->q[2] = n0;
  if (!(n0 > 1e-300)) return;
  int it = 0;
  if (sym) {
    double *po = vec(m, 4), rz = 1, al = 0;
    for (; it < maxIt; it++) {
      m->rs = sqrt(n / rr);
      m->r = r;
      m->q = it ? q : 0;
      cycle(m, 0, &nu, &de);
      const double zs = m->ms / m->rs, nz = nu * zs, be = it ? -al * de * zs / rz : 0;
      double *t = po;
      po = p;
      p = t;
      a = (VecA){.m = m, .F = m->L[0].x, .A = it ? po : 0, .X = p, .Y = q, .c1 = zs, .c2 = be, .s1 = s1, .s2 = s2};
      par(nB, dir_task, &a);
      rz = nz;
      const double pq = total(s1, nB);
      if (!(fabs(pq) > 1e-300)) break;
      al = rz / pq;
      a = (VecA){.m = m, .A = p, .B = q, .X = x, .Y = r, .c1 = al, .s1 = s1, .s2 = s2};
      par(nB, step_task, &a);
      rr = total(s1, nB);
      if (sqrt(rr) < tol * n0) {
        it++;
        break;
      }
    }
  } else {
    double *r0 = vec(m, 5), *s = vec(m, 6), *t = vec(m, 7), rho = 1, al = 1, w = 1, rh = rr;
    for (; it < maxIt; it++) {
      if (fabs(rh) < 1e-300) break;
      const double be = rh / rho * al / w;
      rho = rh;
      a = (VecA){.m = m, .A = r, .B = q, .X = p, .c1 = be, .c2 = w, .flag = it ? 0 : 3, .s1 = s1, .s2 = s2};
      par(nB, bi_task, &a);
      m->rs = sqrt(n / rr);
      const double zs = m->ms / m->rs;
      m->q = 0;
      m->r = p;
      cycle(m, 0, &nu, &de);
      a = (VecA){.m = m, .F = m->L[0].x, .B = r0, .X = q, .c1 = zs, .s1 = s1, .s2 = s2};
      par(nB, mulf_task, &a);
      const double d1 = total(s1, nB);
      if (!(fabs(d1) > 1e-300)) break;
      al = rho / d1;
      a = (VecA){.m = m, .A = r, .B = q, .F = m->L[0].x, .X = x, .Y = s, .c1 = al, .c2 = al * zs, .flag = 1, .s1 = s1, .s2 = s2};
      par(nB, bi_task, &a);
      m->r = s;
      cycle(m, 0, &nu, &de);
      a = (VecA){.m = m, .F = m->L[0].x, .B = s, .X = t, .c1 = zs, .s1 = s1, .s2 = s2};
      par(nB, mulf_task, &a);
      const double ts = total(s1, nB), tt = total(s2, nB);
      w = tt > 0 ? ts / tt : 0;
      a = (VecA){.m = m, .A = s, .B = t, .C = r0, .F = m->L[0].x, .X = x, .Y = r, .c1 = w * zs, .c2 = w, .flag = 2, .s1 = s1, .s2 = s2};
      par(nB, bi_task, &a);
      rr = total(s1, nB);
      rh = total(s2, nB);
      if (sqrt(rr) < tol * n0) {
        it++;
        break;
      }
      if (!w) break;
    }
    /* the preconditioner varies from call to call, which can break BiCGStab down: start again with a method that cannot diverge */
    if (!(sqrt(rr) <= n0)) {
      a = (VecA){.m = m, .A = c->p[0], .X = x, .s1 = s1, .s2 = s2};
      par(nB, in_task, &a);
      it += amg_gcr(m, x, B, tol, maxIt);
    }
  }
  a = (VecA){.m = m, .A = x, .X = c->p[0], .s1 = s1, .s2 = s2};
  par(nB, out_task, &a);
  c->q[0] = it;
  c->q[2] = sqrt(rr);
}
/* amgInfo(h, q -> [levels, rows and entries of each ...]) */
static void k_amgInfo(Call *c) {
  const Amg *m = (const Amg *)c->h;
  c->q[0] = m->nL;
  c->q[1] = (double)m->o.bytes;
  for (int l = 0, i = 2; l < m->nL && i + 2 < c->nq; l++) {
    c->q[i++] = m->L[l].A->n;
    c->q[i++] = m->L[l].nl + m->L[l].nu + m->L[l].no;
    c->q[i++] = m->L[l].A->nB;
  }
}
