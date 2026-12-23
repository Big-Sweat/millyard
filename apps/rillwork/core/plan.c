/* Work split of a mesh: compact blocks of cells, the matrix pattern in that order, and the faces every block has to visit.
   The number of blocks depends only on the number of cells, never on the number of threads. */
#include "core.h"

static void *grab(Obj *o, size_t bytes) {
  o->bytes += bytes;
  return alloc64(bytes ? bytes : 8);
}
#define NEW(obj, T, n) ((T *)grab(&(obj)->o, sizeof(T) * (size_t)(n)))

/* a power of two: at most 4096 cells a block, and about 128 blocks as long as that leaves them 384 cells */
static int block_count(int n) {
  int b = 1;
  while (n / b > 4096 || (b < 128 && n / b > 768)) b *= 2;
  return b;
}

/* ---------- bundles ----------
   In thin wall layers a cell depends on the cells above and below it thousands of times more than on those beside it. A block that cuts through
   such a column makes every solver slow, so cells tied by links far stronger than the others around them are bundled first and never parted
   (up to a size limit). root[c] is the bundle of every cell. */
#define STRONG 8.0 /* a link counts as strong from this many times the weaker links of both its cells */
static int find_root(int *r, int c) {
  while (r[c] != c) c = r[c] = r[r[c]];
  return c;
}
static void bundle(int n, int nInt, const int *owner, const int *neigh, const double *w, int cap, int *root) {
  /* what counts as a weak link of a cell: the value three tenths of the way up its sorted links */
  int *at = calloc((size_t)n + 1, sizeof(int)), *size = malloc(sizeof(int) * (size_t)n);
  for (int f = 0; f < nInt; f++) {
    at[owner[f] + 1]++;
    at[neigh[f] + 1]++;
  }
  for (int c = 0; c < n; c++) at[c + 1] += at[c];
  double *v = malloc(sizeof(double) * ((size_t)at[n] + 1)), *weak = malloc(sizeof(double) * (size_t)n);
  int *pos = malloc(sizeof(int) * (size_t)n);
  memcpy(pos, at, sizeof(int) * (size_t)n);
  for (int f = 0; f < nInt; f++) {
    v[pos[owner[f]]++] = w[f];
    v[pos[neigh[f]]++] = w[f];
  }
  for (int c = 0; c < n; c++) {
    double *p = v + at[c];
    const int m = at[c + 1] - at[c];
    for (int i = 1; i < m; i++) {
      const double x = p[i];
      int j = i;
      for (; j > 0 && p[j - 1] > x; j--) p[j] = p[j - 1];
      p[j] = x;
    }
    weak[c] = m ? p[(3 * m) / 10] : 0;
    root[c] = c;
    size[c] = 1;
  }
  /* strongest first, in steps of a factor of two */
  int count[65] = {0};
  uint8_t *step = malloc((size_t)nInt + 1);
  for (int f = 0; f < nInt; f++) {
    const double lim = dmax(weak[owner[f]], weak[neigh[f]]);
    int e = 0;
    if (w[f] >= STRONG * lim && w[f] > 0) {
      frexp(lim > 0 ? w[f] / lim : 1e18, &e);
      e = imax(1, imin(63, e));
    }
    step[f] = (uint8_t)e;
    count[e]++;
  }
  int *order = malloc(sizeof(int) * ((size_t)nInt + 1)), start[65];
  for (int e = 63, s = 0; e >= 0; e--) {
    start[e] = s;
    s += count[e];
  }
  const int strong = nInt - count[0];
  for (int f = 0; f < nInt; f++)
    if (step[f]) order[start[step[f]]++] = f;
  for (int i = 0; i < strong; i++) {
    const int a = find_root(root, owner[order[i]]), b = find_root(root, neigh[order[i]]);
    if (a == b || size[a] + size[b] > cap) continue;
    const int lo = imin(a, b), hi = imax(a, b);
    root[hi] = lo;
    size[lo] += size[hi];
  }
  for (int c = 0; c < n; c++) root[c] = find_root(root, c);
  free(at);
  free(size);
  free(v);
  free(weak);
  free(pos);
  free(step);
  free(order);
}

/* ---------- cutting the bundles into compact blocks: halve along the longest side, again and again ---------- */
typedef struct {
  const double *x[3];
  const int *w; /* cells in each bundle */
  int *id;
  int *bs;    /* first bundle of every block */
  int leaves; /* subtrees that are done in parallel */
} Cut;
/* reorder id[lo..hi) so that a front part holding about `want` cells comes before the rest along x; returns where the front part ends */
static int split(const Cut *c, const double *x, int lo, int hi, int64_t want) {
  /* quickselect on (x, id), so ties do not depend on the order of the input */
#define LESS(a, b) (x[a] < x[b] || (x[a] == x[b] && (a) < (b)))
  int *id = c->id;
  while (hi - lo > 1) {
    const int m = lo + (hi - lo) / 2, a = id[lo], b = id[m], d = id[hi - 1];
    const int p = LESS(a, b) ? (LESS(b, d) ? b : LESS(a, d) ? d : a) : (LESS(a, d) ? a : LESS(b, d) ? d : b);
    int i = lo - 1, j = hi;
    for (;;) {
      do i++;
      while (LESS(id[i], p));
      do j--;
      while (LESS(p, id[j]));
      if (i >= j) break;
      const int t = id[i];
      id[i] = id[j];
      id[j] = t;
    }
    const int cut = i == j ? i : j + 1; /* before cut: smaller; when i == j the pivot sits at i */
    int64_t s = 0;
    for (int k = lo; k < cut; k++) s += c->w[id[k]];
    if (want < s) hi = cut;
    else if (i == j) {
      const int wp = c->w[id[i]];
      if (want < s + wp) return want - s < s + wp - want ? i : i + 1; /* the pivot straddles the cut: put it on the side it fits better */
      want -= s + wp;
      lo = i + 1;
    } else {
      want -= s;
      lo = cut;
    }
  }
#undef LESS
  return hi > lo && want * 2 > c->w[id[lo]] ? hi : lo;
}
static void halve(const Cut *c, int lo, int hi, int b0, int nb, int stop) {
  while (nb > stop) {
    double L = -1;
    int d = 0;
    int64_t all = 0;
    for (int i = lo; i < hi; i++) all += c->w[c->id[i]];
    for (int q = 0; q < 3; q++) {
      double a = 1e300, b = -1e300;
      const double *x = c->x[q];
      if (!x) continue;
      for (int i = lo; i < hi; i++) {
        const double v = x[c->id[i]];
        if (v < a) a = v;
        if (v > b) b = v;
      }
      if (b - a > L * (1 + 1e-9)) {
        L = b - a;
        d = q;
      }
    }
    const int half = nb / 2, mid = split(c, c->x[d], lo, hi, all * half / nb);
    c->bs[b0 + half] = mid;
    halve(c, lo, mid, b0, half, stop);
    lo = mid;
    b0 += half;
    nb -= half;
  }
}
static void halve_task(void *a, int b, int t) {
  const Cut *c = a;
  (void)t;
  const int nb = c->bs[-1], w = nb / c->leaves;
  halve(c, c->bs[b * w], c->bs[(b + 1) * w], b * w, w, 1);
}

/* ---------- pattern ---------- */
typedef struct {
  const int *ia, *ja, *ord, *inv, *bs;
  Pat *A;
  int *kl, *ku, *ko, *cl, *cu, *co, *cr;
  int fill;
} PatA;
static void pat_task(void *a_, int b, int t) {
  (void)t;
  PatA *a = a_;
  Pat *A = a->A;
  const int r0 = a->bs[b], r1 = a->bs[b + 1];
  if (!a->fill) {
    int nl = 0, nu = 0, no = 0, nr = 0;
    for (int r = r0; r < r1; r++) {
      const int c = a->ord[r];
      int o = 0;
      for (int k = a->ia[c]; k < a->ia[c + 1]; k++) {
        const int j = a->inv[a->ja[k]];
        if (j < r0 || j >= r1 || j == r) o++;
        else if (j < r) nl++;
        else nu++;
      }
      no += o;
      nr += o > 0;
    }
    a->cl[b + 1] = nl;
    a->cu[b + 1] = nu;
    a->co[b + 1] = no;
    a->cr[b + 1] = nr;
    return;
  }
  int l = a->cl[b], u = a->cu[b], o = a->co[b], q = a->cr[b];
  for (int r = r0; r < r1; r++) {
    const int c = a->ord[r], o0 = o;
    A->pl[r] = l;
    A->pu[r] = u;
    for (int k = a->ia[c]; k < a->ia[c + 1]; k++) {
      const int j = a->inv[a->ja[k]];
      if (j < r0 || j >= r1 || j == r) {
        A->jo[o] = j;
        a->ko[o++] = k;
      } else if (j < r) {
        A->jl[l] = (uint16_t)(j - r0);
        a->kl[l++] = k;
      } else {
        A->ju[u] = (uint16_t)(j - r0);
        a->ku[u++] = k;
      }
    }
    if (o > o0) {
      A->ro[q] = r;
      A->po[q++] = o0;
    }
  }
}
static void tl_task(void *p_, int b, int t) {
  (void)t;
  Plan *p = p_;
  const Pat *A = &p->A;
  const int r0 = A->bs[b], r1 = A->bs[b + 1];
  for (int r = r0; r < r1; r++)
    for (int k = A->pl[r]; k < A->pl[r + 1]; k++) {
      const int j = r0 + A->jl[k], i = r - r0;
      p->tl[k] = -1;
      int seen = 0; /* the same pair of cells may share several faces: match them in order */
      for (int q = A->pl[r]; q < k; q++) seen += A->jl[q] == A->jl[k];
      for (int q = A->pu[j]; q < A->pu[j + 1]; q++)
        if (A->ju[q] == i && !seen--) {
          p->tl[k] = q;
          break;
        }
    }
}

static void plan_drop(Obj *o) {
  Plan *p = (Plan *)o;
  void *all[] = {p->ord, p->inv, p->A.bs, p->A.pl, p->A.pu, p->A.jl, p->A.ju, p->A.os, p->A.ro, p->A.po, p->A.jo, p->kl, p->ku, p->ko, p->tl,
                 p->fs, p->ff, p->fP, p->fN, p->lP, p->lN, p->own, p->geo, p->hs, p->hf, p->hl, p->bgeo, p->work, p->carry, p->part};
  for (size_t i = 0; i < sizeof all / sizeof *all; i++) free64(all[i]);
  free(p);
}

static double *plan_work(Plan *p, size_t n) {
  if (p->workCap < n) {
    free64(p->work);
    p->o.bytes += (n - p->workCap) * sizeof(double);
    p->work = alloc64(n * sizeof(double));
    p->workCap = n;
  }
  return p->work;
}

/* faces */
typedef struct {
  Plan *p;
  const int *cf, *cfl, *owner, *neigh;
  int *cnt, *hc;
  int nInt, fill;
} FaceA;
static int cmpi(const void *a, const void *b) { return *(const int *)a - *(const int *)b; }
static void face_task(void *a_, int b, int t) {
  FaceA *a = a_;
  Plan *p = a->p;
  const int r0 = p->A.bs[b], r1 = p->A.bs[b + 1], m = r1 - r0;
  if (!a->fill) {
    int n = 0, h = 0;
    for (int r = r0; r < r1; r++) {
      const int c = p->ord[r];
      for (int k = a->cf[c]; k < a->cf[c + 1]; k++) {
        const int f = a->cfl[k];
        if (f >= a->nInt) h++;
        else {
          const int o = p->inv[a->owner[f]];
          /* a face inside the block is counted once, for its owner; a periodic face may join a cell to itself and is listed twice there */
          n += o == r ? (k == a->cf[c] || a->cfl[k - 1] != f) : (o < r0 || o >= r1);
        }
      }
    }
    a->cnt[b + 1] = (n + 3) & ~3;
    a->hc[b + 1] = h;
    return;
  }
  int n = 0, h = p->hs[b], *id = scratch(t, sizeof(int) * (size_t)(p->fs[b + 1] - p->fs[b] + 4 + m));
  for (int r = r0; r < r1; r++) {
    const int c = p->ord[r];
    for (int k = a->cf[c]; k < a->cf[c + 1]; k++) {
      const int f = a->cfl[k];
      if (f >= a->nInt) {
        p->hf[h] = f;
        p->hl[h++] = (uint16_t)(r - r0);
      } else {
        const int o = p->inv[a->owner[f]];
        if (o == r ? (k == a->cf[c] || a->cfl[k - 1] != f) : (o < r0 || o >= r1)) id[n++] = f;
      }
    }
  }
  qsort(id, n, sizeof(int), cmpi);
  for (int i = 0, k = p->fs[b]; k < p->fs[b + 1]; i++, k++) {
    const int real = i < n, f = id[real ? i : n - 1], P = a->owner[f], N = a->neigh[f], x = p->inv[P], y = p->inv[N];
    p->ff[k] = f;
    p->fP[k] = P;
    p->fN[k] = N;
    p->lP[k] = (uint16_t)(real && x >= r0 && x < r1 ? x - r0 : m);
    p->lN[k] = (uint16_t)(real && y >= r0 && y < r1 ? y - r0 : m);
    p->own[k] = real && x >= r0 && x < r1;
  }
  /* boundary faces in ascending order, each with its cell */
  const int h0 = p->hs[b], nh = h - h0;
  for (int i = 1; i < nh; i++) {
    const int f = p->hf[h0 + i];
    const uint16_t l = p->hl[h0 + i];
    int j = i;
    for (; j > 0 && p->hf[h0 + j - 1] > f; j--) {
      p->hf[h0 + j] = p->hf[h0 + j - 1];
      p->hl[h0 + j] = p->hl[h0 + j - 1];
    }
    p->hf[h0 + j] = f;
    p->hl[h0 + j] = l;
  }
}
static void sum_up(int *v, int n) {
  v[0] = 0;
  for (int i = 0; i < n; i++) v[i + 1] += v[i];
}

/* plan(h: none, ia, ja, cx?, cy?, cz?, cf?, cfl?, owner?, neigh?, strength of the link through each interior face?,
   q: [nc, nnz, nf, nInt, blocks or 0]) */
static void k_plan(Call *c) {
  const int n = (int)c->q[0], nnz = (int)c->q[1], nf = (int)c->q[2], nInt = (int)c->q[3];
  const int *ia = c->p[0], *ja = c->p[1], *cf = c->p[5], *cfl = c->p[6], *owner = c->p[7], *neigh = c->p[8];
  if (n < 1 || c->len[0] < n + 1 || c->len[1] < nnz || ia[n] != nnz) {
    c->err = "matrix pattern does not fit";
    return;
  }
  for (int i = 0; i < n; i++)
    if (ia[i] > ia[i + 1]) {
      c->err = "matrix pattern is not in order";
      return;
    }
  for (int k = 0; k < nnz; k++)
    if (ja[k] < 0 || ja[k] >= n) {
      c->err = "matrix pattern points outside the mesh";
      return;
    }
  Plan *p = calloc(1, sizeof *p);
  p->o = (Obj){1, n, nnz, nf, nInt, nf - nInt, plan_drop, sizeof *p};
  p->n = p->A.n = n;
  int nB = block_count(n);
  if (c->q[4] > 0) /* tests may ask for another split */
    for (nB = 1; nB < (int)c->q[4] && nB < n; nB *= 2);
  while (n / nB > 60000) nB *= 2; /* places inside a block are counted with 16 bits */
  p->nB = p->A.nB = nB;
  int *bs0 = grab(&p->o, sizeof(int) * (size_t)(nB + 2));
  /* bs0[0] keeps the count for the tasks; the starts follow */
  int *bs = bs0 + 1;
  bs0[0] = nB;
  p->ord = NEW(p, int, n);
  p->inv = NEW(p, int, n);
  for (int i = 0; i < n; i++) p->ord[i] = i;
  bs[0] = 0;
  bs[nB] = n;
  const double *link = c->p[9];
  if (c->p[2] && nB > 1) {
    int *root = p->inv, *num = malloc(sizeof(int) * (size_t)n), *w = calloc((size_t)n, sizeof(int)), m = 0;
    if (link && owner && neigh) bundle(n, nInt, owner, neigh, link, imax(1, (int)((int64_t)n * 3 / 4 / nB)), root);
    else
      for (int i = 0; i < n; i++) root[i] = i;
    for (int i = 0; i < n; i++) num[i] = root[i] == i ? m++ : num[root[i]];
    double *x[3] = {0, 0, 0};
    for (int q = 0; q < 3; q++) {
      const double *src = c->p[2 + q];
      if (!src) continue;
      x[q] = calloc((size_t)m, sizeof(double));
      for (int i = 0; i < n; i++) x[q][num[i]] += src[i];
    }
    for (int i = 0; i < n; i++) w[num[i]]++;
    for (int q = 0; q < 3; q++)
      if (x[q])
        for (int i = 0; i < m; i++) x[q][i] /= w[i];
    int *id = malloc(sizeof(int) * (size_t)m);
    for (int i = 0; i < m; i++) id[i] = i;
    bs[nB] = m;
    Cut cut = {{x[0], x[1], x[2]}, w, id, bs, imin(nB, 16)};
    halve(&cut, 0, m, 0, nB, nB / cut.leaves);
    par(cut.leaves, halve_task, &cut);
    /* inside a block the cells keep the order of the mesh, which runs with the flow and keeps neighbours close */
    int *home = w;
    for (int b = 0; b < nB; b++)
      for (int i = bs[b]; i < bs[b + 1]; i++) home[id[i]] = b;
    int *at = calloc((size_t)nB + 1, sizeof(int));
    for (int i = 0; i < n; i++) at[home[num[i]] + 1]++;
    for (int b = 0; b < nB; b++) at[b + 1] += at[b];
    memcpy(bs, at, sizeof(int) * (size_t)(nB + 1));
    for (int i = 0; i < n; i++) p->ord[at[home[num[i]]]++] = i;
    free(at);
    free(id);
    free(num);
    free(w);
    for (int q = 0; q < 3; q++) free(x[q]);
  } else
    for (int b = 1; b < nB; b++) bs[b] = (int)((int64_t)n * b / nB);
  for (int i = 0; i < n; i++) p->inv[p->ord[i]] = i;
  Pat *A = &p->A;
  A->bs = NEW(p, int, nB + 1);
  memcpy(A->bs, bs, sizeof(int) * (size_t)(nB + 1));
  free64(bs0);
  for (int b = 0; b < nB; b++) A->maxb = imax(A->maxb, A->bs[b + 1] - A->bs[b]);
  int *cc = calloc((size_t)(nB + 1) * 4, sizeof(int));
  PatA a = {ia, ja, p->ord, p->inv, A->bs, A, 0, 0, 0, cc, cc + nB + 1, cc + 2 * (nB + 1), cc + 3 * (nB + 1), 0};
  par(nB, pat_task, &a);
  sum_up(a.cl, nB);
  sum_up(a.cu, nB);
  sum_up(a.co, nB);
  sum_up(a.cr, nB);
  A->nO = a.cr[nB];
  A->pl = NEW(p, int, n + 1);
  A->pu = NEW(p, int, n + 1);
  A->jl = NEW(p, uint16_t, a.cl[nB]);
  A->ju = NEW(p, uint16_t, a.cu[nB]);
  A->os = NEW(p, int, nB + 1);
  A->ro = NEW(p, int, A->nO);
  A->po = NEW(p, int, A->nO + 1);
  A->jo = NEW(p, int, a.co[nB]);
  memcpy(A->os, a.cr, sizeof(int) * (size_t)(nB + 1));
  p->kl = a.kl = NEW(p, int, a.cl[nB]);
  p->ku = a.ku = NEW(p, int, a.cu[nB]);
  p->ko = a.ko = NEW(p, int, a.co[nB]);
  p->tl = NEW(p, int, a.cl[nB]);
  a.fill = 1;
  par(nB, pat_task, &a);
  A->pl[n] = a.cl[nB];
  A->pu[n] = a.cu[nB];
  A->po[A->nO] = a.co[nB];
  par(nB, tl_task, p);
  if (cf && owner) {
    FaceA f = {p, cf, cfl, owner, neigh, cc, cc + nB + 1, nInt, 0};
    memset(cc, 0, sizeof(int) * (size_t)(nB + 1) * 4);
    par(nB, face_task, &f);
    sum_up(f.cnt, nB);
    sum_up(f.hc, nB);
    p->nfe = f.cnt[nB];
    p->fs = NEW(p, int, nB + 1);
    p->hs = NEW(p, int, nB + 1);
    memcpy(p->fs, f.cnt, sizeof(int) * (size_t)(nB + 1));
    memcpy(p->hs, f.hc, sizeof(int) * (size_t)(nB + 1));
    p->ff = NEW(p, int, p->nfe);
    p->fP = NEW(p, int, p->nfe);
    p->fN = NEW(p, int, p->nfe);
    p->lP = NEW(p, uint16_t, p->nfe);
    p->lN = NEW(p, uint16_t, p->nfe);
    p->own = NEW(p, uint8_t, p->nfe);
    p->hf = NEW(p, int, f.hc[nB]);
    p->hl = NEW(p, uint16_t, f.hc[nB]);
    p->bgeo = NEW(p, double, (size_t)BG_N * f.hc[nB]);
    f.fill = 1;
    par(nB, face_task, &f);
  }
  free(cc);
  p->part = NEW(p, double, 8 * (size_t)nB);
  c->made = &p->o;
}

/* geom(plan, rPx..z, rNx..z, Sx..z, gD, fw, sk, skf, pSx, pSy, dx..z, Sm, q: [two, axi]) copies the face geometry into block order */
typedef struct {
  Plan *p;
  double **v;
} GeoA;
static void geo_task(void *a_, int b, int t) {
  (void)t;
  GeoA *a = a_;
  Plan *p = a->p;
  double **v = a->v;
  double *to[] = {p->rPx, p->rPy, p->rPz, p->rNx, p->rNy, p->rNz, p->Sx, p->Sy, p->Sz, p->gD, p->fw};
  const int lo = p->fs[b], hi = p->fs[b + 1];
  for (int q = 0; q < 11; q++)
    for (int k = lo; k < hi; k++) to[q][k] = v[q][p->ff[k]];
  if (p->skew)
    for (int k = lo; k < hi; k++) {
      const int f = 3 * p->ff[k];
      p->skx[k] = v[11][f];
      p->sky[k] = v[11][f + 1];
      p->skz[k] = v[11][f + 2];
    }
  if (p->axi)
    for (int k = lo; k < hi; k++) {
      p->pSx[k] = v[13][p->ff[k]];
      p->pSy[k] = v[14][p->ff[k]];
    }
  for (int h = p->hs[b]; h < p->hs[b + 1]; h++) {
    const int f = p->hf[h];
    double *g = p->bgeo + (size_t)BG_N * h;
    g[BG_RX] = v[0][f];
    g[BG_RY] = v[1][f];
    g[BG_RZ] = v[2][f];
    g[BG_DX] = v[15][f];
    g[BG_DY] = v[16][f];
    g[BG_DZ] = v[17][f];
    g[BG_SX] = v[6][f];
    g[BG_SY] = v[7][f];
    g[BG_SZ] = v[8][f];
    g[BG_GD] = v[9][f];
    g[BG_SM] = v[18][f];
    g[BG_PX] = v[13][f];
    g[BG_PY] = v[14][f];
  }
}
static void k_geom(Call *c) {
  Plan *p = (Plan *)c->h;
  if (!p->fs) {
    c->err = "this plan has no faces";
    return;
  }
  p->two = c->q[0] != 0;
  p->axi = c->q[1] != 0;
  const uint8_t *skf = c->p[12];
  p->skew = 0;
  for (int f = 0; f < p->o.nInt; f++)
    if (skf[f]) {
      p->skew = 1;
      break;
    }
  const size_t n = (size_t)p->nfe + 8;
  const int cols = 11 + (p->skew ? 3 : 0) + (p->axi ? 2 : 0);
  if (p->geoCap < n * cols) {
    free64(p->geo);
    p->o.bytes -= p->geoCap * sizeof(double);
    p->geoCap = n * cols;
    p->geo = NEW(p, double, p->geoCap);
  }
  double **set[] = {&p->rPx, &p->rPy, &p->rPz, &p->rNx, &p->rNy, &p->rNz, &p->Sx, &p->Sy, &p->Sz, &p->gD, &p->fw};
  double *at = p->geo;
  for (int q = 0; q < 11; q++, at += n) *set[q] = at;
  p->skx = p->sky = p->skz = 0;
  p->pSx = p->Sx;
  p->pSy = p->Sy;
  if (p->skew) {
    p->skx = at;
    p->sky = at + n;
    p->skz = at + 2 * n;
    at += 3 * n;
  }
  if (p->axi) {
    p->pSx = at;
    p->pSy = at + n;
  }
  GeoA a = {p, (double **)c->p};
  par(p->nB, geo_task, &a);
}
/* order(plan, ord, inv, block starts?) hands the order of the cells to JavaScript, for tests */
static void k_order(Call *c) {
  Plan *p = (Plan *)c->h;
  if (c->p[0]) memcpy(c->p[0], p->ord, sizeof(int) * (size_t)p->n);
  if (c->p[1] && c->len[1] > p->nB) memcpy(c->p[1], p->A.bs, sizeof(int) * (size_t)(p->nB + 1));
  c->q[0] = p->nB;
  c->q[1] = p->nfe;
  c->q[2] = p->A.nO;
  c->q[3] = (double)p->o.bytes;
  c->q[4] = p->A.po[p->A.nO];
}
