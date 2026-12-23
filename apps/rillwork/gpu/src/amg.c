#include "amg.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
typedef struct {
  int n, own;
  const int *ia, *ja;
  const double *a;
  int *agg, *map; /* to the next level, in this level's own numbering */
} Csr;
/* one pass of pairing along the strongest negative coupling: the rule of the JavaScript solver */
static int pairs(const Csr *A, int *agg) {
  int nc = 0;
  for (int i = 0; i < A->n; i++) agg[i] = -1;
  for (int i = 0; i < A->n; i++) {
    if (agg[i] >= 0) continue;
    int b = -1, b2 = -1;
    double m = 0, m2 = 0;
    for (int k = A->ia[i]; k < A->ia[i + 1]; k++) {
      const double v = -A->a[k];
      const int j = A->ja[k];
      if (j == i) continue; /* a periodic pair one cell wide: the cell is its own neighbour */
      if (agg[j] < 0) {
        if (v > m) m = v, b = j;
      } else if (v > m2) m2 = v, b2 = j;
    }
    if (b >= 0 && m >= 0.25 * m2) agg[i] = agg[b] = nc++;
    else if (b2 >= 0 && agg[b2] >= 0) agg[i] = agg[b2];
    else if (b >= 0) agg[i] = agg[b] = nc++;
    else agg[i] = nc++;
  }
  return nc;
}
/* off-diagonal part of the coarse matrix; map: coarse entry of every fine entry, or -1 inside an aggregate */
static int coarsen(const Csr *A, const int *agg, int nc, Csr *C, int keep) {
  const int n = A->n, nnz = A->ia[n];
  int *cnt = calloc((size_t)nc + 2, sizeof(int)), *mem = malloc(((size_t)n + 1) * sizeof(int)), *mark = malloc(((size_t)nc + 1) * sizeof(int));
  int *ia = malloc(((size_t)nc + 1) * sizeof(int)), *ja = malloc(((size_t)nnz + 1) * sizeof(int)), *map = keep ? malloc(((size_t)nnz + 1) * sizeof(int)) : NULL;
  double *a = malloc(((size_t)nnz + 1) * sizeof(double));
  int ok = cnt && mem && mark && ia && ja && a && (map || !keep), q = 0;
  if (ok) {
    for (int i = 0; i < n; i++) cnt[agg[i] + 2]++;
    for (int i = 0; i < nc; i++) cnt[i + 2] += cnt[i + 1];
    for (int i = 0; i < n; i++) mem[cnt[agg[i] + 1]++] = i;
    for (int i = 0; i < nc; i++) mark[i] = -1;
    for (int c = 0; c < nc; c++) {
      const int st = q;
      ia[c] = q;
      for (int m = cnt[c]; m < cnt[c + 1]; m++) {
        const int i = mem[m];
        for (int k = A->ia[i]; k < A->ia[i + 1]; k++) {
          const int e = agg[A->ja[k]];
          if (e == c) {
            if (map) map[k] = -1;
            continue;
          }
          if (mark[e] < st) {
            mark[e] = q;
            ja[q] = e;
            a[q++] = 0;
          }
          a[mark[e]] += A->a[k];
          if (map) map[k] = mark[e];
        }
      }
    }
    ia[nc] = q;
  }
  free(cnt);
  free(mem);
  free(mark);
  C->n = nc;
  C->own = 1;
  C->ia = ia;
  C->ja = ja;
  C->a = a;
  C->agg = C->map = NULL;
  ((Csr *)(uintptr_t)A)->map = map;
  return ok ? 0 : -1;
}
static void drop(Csr *A) {
  if (A->own) {
    free((void *)(uintptr_t)A->ia);
    free((void *)(uintptr_t)A->ja);
    free((void *)(uintptr_t)A->a);
  }
  free(A->agg);
  free(A->map);
  memset(A, 0, sizeof *A);
}
void hier_free(Hier *h) {
  free(h->sp);
  free(h->col);
  free(h->map);
  free(h->gp);
  free(h->gi);
  free(h->agg);
  free(h->cp);
  free(h->perm);
  memset(h, 0, sizeof *h);
}
int hier_build(Hier *h, int n, const int *ia, const int *ja, const double *a) {
  Csr L[MR_LEVELS];
  int *old[MR_LEVELS] = {0}, *new[MR_LEVELS] = {0}, *pos[MR_LEVELS] = {0}, nl = 1, bad = 0;
  memset(L, 0, sizeof L);
  memset(h, 0, sizeof *h);
  L[0].n = n;
  L[0].ia = ia;
  L[0].ja = ja;
  L[0].a = a;
  while (nl < MR_LEVELS && L[nl - 1].n > 16 && !bad) {
    Csr *f = &L[nl - 1], half;
    memset(&half, 0, sizeof half);
    int *g1 = malloc(((size_t)f->n + 1) * sizeof(int)), *g2 = NULL;
    if (!g1) {
      bad = 1;
      break;
    }
    const int n1 = pairs(f, g1);
    if (coarsen(f, g1, n1, &half, 0)) bad = 1;
    int n2 = 0;
    if (!bad && !(g2 = malloc(((size_t)n1 + 1) * sizeof(int)))) bad = 1;
    if (!bad) {
      n2 = pairs(&half, g2);
      for (int i = 0; i < f->n; i++) g1[i] = g2[g1[i]];
    }
    free(g2);
    drop(&half);
    if (bad || n2 > 0.9 * f->n) {
      free(g1);
      break;
    }
    if (coarsen(f, g1, n2, &L[nl], 1)) bad = 1;
    f->agg = g1;
    nl++;
  }
  /* number every level so that the members of an aggregate are neighbours, from the coarsest down */
  h->levels = nl;
  for (int l = nl - 1; l >= 0 && !bad; l--) {
    const int m = L[l].n;
    old[l] = malloc(((size_t)m + 1) * sizeof(int));
    new[l] = malloc(((size_t)m + 1) * sizeof(int));
    if (!old[l] || !new[l]) {
      bad = 1;
      break;
    }
    if (l == nl - 1)
      for (int i = 0; i < m; i++) old[l][i] = new[l][i] = i;
    else {
      int *at = calloc((size_t)L[l + 1].n + 2, sizeof(int));
      if (!at) {
        bad = 1;
        break;
      }
      for (int i = 0; i < m; i++) at[new[l + 1][L[l].agg[i]] + 1]++;
      for (int i = 0; i < L[l + 1].n; i++) at[i + 1] += at[i];
      for (int i = 0; i < m; i++) {
        const int q = at[new[l + 1][L[l].agg[i]]]++;
        old[l][q] = i;
        new[l][i] = q;
      }
      free(at);
    }
  }
  int rows = 0;
  size_t entries = 0;
  for (int l = 0; l < nl; l++) {
    h->n[l] = L[l].n;
    h->r0[l] = rows;
    rows += (L[l].n + 1 + MR_SLICE - 1) / MR_SLICE * MR_SLICE; /* at least one spare row, so that cp[I + 1] exists */
  }
  h->r0[nl] = h->rows = rows;
  if (!bad && !(h->sp = calloc((size_t)rows / MR_SLICE + 1, sizeof(int)))) bad = 1;
  for (int l = 0; l < nl && !bad; l++) {
    h->e0[l] = (int)entries;
    for (int s = 0; s < (h->r0[l + 1] - h->r0[l]) / MR_SLICE; s++) {
      int w = 0;
      for (int i = s * MR_SLICE; i < (s + 1) * MR_SLICE && i < L[l].n; i++) {
        const int o = old[l][i], len = L[l].ia[o + 1] - L[l].ia[o];
        if (len > w) w = len;
      }
      h->sp[h->r0[l] / MR_SLICE + s] = (int)entries;
      entries += (size_t)w * MR_SLICE;
      if (entries > 2000000000u) bad = 1;
    }
  }
  if (!bad) {
    h->e0[nl] = h->entries = (int)entries;
    h->sp[rows / MR_SLICE] = (int)entries;
    h->col = malloc((entries + 1) * sizeof(int));
    h->map = malloc(((size_t)h->e0[1 < nl ? 1 : nl] + 1) * sizeof(int));
    h->agg = calloc((size_t)rows + 1, sizeof(int));
    h->cp = calloc((size_t)rows + 1, sizeof(int));
    h->perm = malloc(((size_t)n + 1) * sizeof(int));
    const size_t nc = entries - (size_t)h->e0[1 < nl ? 1 : nl];
    h->gp = calloc(nc + 2, sizeof(int));
    if (!h->col || !h->map || !h->agg || !h->cp || !h->perm || !h->gp) bad = 1;
  }
  if (!bad) {
    memcpy(h->perm, old[0], (size_t)n * sizeof(int));
    for (int i = 0; i < h->e0[1 < nl ? 1 : nl]; i++) h->map[i] = -1;
    for (int l = 0; l < nl && !bad; l++) {
      const Csr *A = &L[l];
      const int r0 = h->r0[l];
      if (!(pos[l] = malloc(((size_t)A->ia[A->n] + 1) * sizeof(int)))) {
        bad = 1;
        break;
      }
      for (int r = r0; r < h->r0[l + 1]; r++) /* padding refers to the row itself */
        for (int o = h->sp[r / MR_SLICE] + r % MR_SLICE; o < h->sp[r / MR_SLICE + 1]; o += MR_SLICE) h->col[o] = r;
      for (int i = 0; i < A->n; i++) {
        int o = h->sp[(r0 + i) / MR_SLICE] + i % MR_SLICE;
        for (int k = A->ia[old[l][i]]; k < A->ia[old[l][i] + 1]; k++, o += MR_SLICE) {
          h->col[o] = r0 + new[l][A->ja[k]];
          pos[l][k] = o;
          if (!l) h->map[o] = k;
        }
      }
      if (l + 1 < nl) {
        const int c0 = h->r0[l + 1];
        int I = -1;
        for (int i = 0; i < A->n; i++) {
          const int g = new[l + 1][A->agg[old[l][i]]];
          h->agg[r0 + i] = c0 + g;
          while (I < g) h->cp[c0 + ++I] = r0 + i;
        }
        while (I < L[l + 1].n) h->cp[c0 + ++I] = r0 + A->n;
      }
    }
  }
  /* lists of the finer entries behind every coarse entry */
  if (!bad && nl > 1) {
    const int base = h->e0[1];
    size_t total = 0;
    for (int l = 0; l + 1 < nl; l++)
      for (int k = 0; k < L[l].ia[L[l].n]; k++)
        if (L[l].map[k] >= 0) {
          h->gp[pos[l + 1][L[l].map[k]] - base + 1]++;
          total++;
        }
    for (int q = 0; q < h->entries - base; q++) h->gp[q + 1] += h->gp[q];
    h->lists = (int)total;
    int *at = malloc(((size_t)(h->entries - base) + 1) * sizeof(int));
    h->gi = malloc((total + 1) * sizeof(int));
    if (!at || !h->gi) bad = 1;
    else {
      memcpy(at, h->gp, (size_t)(h->entries - base) * sizeof(int));
      for (int l = 0; l + 1 < nl; l++)
        for (int k = 0; k < L[l].ia[L[l].n]; k++)
          if (L[l].map[k] >= 0) h->gi[at[pos[l + 1][L[l].map[k]] - base]++] = pos[l][k];
    }
    free(at);
  }
  for (int l = 0; l < MR_LEVELS; l++) {
    drop(&L[l]);
    free(old[l]);
    free(new[l]);
    free(pos[l]);
  }
  if (bad) hier_free(h);
  return bad ? -1 : 0;
}
