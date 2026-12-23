/* Cribwork native engine: the processor half of the graphics-card solver (js/gpu.js), on all cores. Every step here has a twin in that file which gives
   the same numbers to rounding, on the same arrays: JavaScript still says what happens when, and does it all itself when this engine isn't there.
   Work is cut into pieces of a fixed size, never by the number of threads, so a hierarchy is the same bit for bit on any computer with these instructions. */
#pragma once
#include "ldl.h"
namespace cw {
/* A matrix of 3x3 (or 1x1) blocks in sliced-ELL form, 32 rows to a slice: entry k of lane l lies at c = start + 32 k + l, its value m at (start + 32 k) bb + 32 m + l */
struct Slab { i64 s0, r0, r1; const uint32_t *sp; uint32_t *cols; float *f; double *d; };
struct Ell { i64 rows = 0; int bs = 3; const int *len = nullptr; const uint16_t *of = nullptr; const Slab *slab = nullptr; bool wide = false; /* wide: 64-bit values */ };
/* The upper half of a coarse matrix by pairs of aggregates, in 64 bits, nk x nk numbers each: row a holds cp[a] .. cp[a+1]-1, columns cj rising from a itself.
   lp, li, ls list the pairs below the diagonal of a row: the other aggregate and where the pair is */
struct Pairs { const int *cp = nullptr, *cj, *lp, *li, *ls; const double *cv; };
struct Level {
  i64 nb = 0, nu = 0, n2 = 0; int bs = 3, nk = 1, dc = 1;               /* blocks, units, units of two blocks; numbers per block, near-null vectors, blocks per row of I */
  Ell A; Pairs C; double *D = nullptr, *B = nullptr;                    /* C: where the exact numbers are when A only has them in 32 bits (all levels but the finest) */
  float *I = nullptr, *S = nullptr; uint8_t *held = nullptr;
  i64 first(i64 u) const { return u < n2 ? 2 * u : u + n2; }
  i64 unit(i64 b) const { return b < 2 * n2 ? b >> 1 : b - n2; }
};
/* where the numbers of a pattern go: made once by mgShape. For row r of blocks, entries rp[r] .. rp[r+1]-1 in storage order: the block column they came from
   (old numbering, blk) and where their first number is in the value array (src), or ~k when the nine places are listed one by one in odd + 9k */
struct Shape {
  i64 n = 0, nb = 0, nu = 0, n2 = 0; int bs = 3, wide = 0;
  int *ob, *at, *first, *len, *node, *back, *rp, *blk, *src, *odd; uint32_t *pos; uint8_t *comp, *held, *kind;
};
/* hands out arrays whose size is only known on the way. kind: 0 int, 1 uint, 2 byte, 3 float, 4 double */
struct Out { virtual void *take(const char *name, int kind, i64 n) = 0; virtual ~Out() {} };

bool mgShape(i64 n, const int *ptr, const int *idx, const int *nodes, const uint8_t *dirs, const double *xyz, int bs, Out &o, Shape &S); /* false: not a pattern for this */
double mgFine(const Shape &S, const int *ptr, const int *idx, const double *a, Level &L);   /* values of the finest level; returns the scale, 0 for an empty matrix */
void mgJacobi(Level &L);
void mgModes(const Shape &S, const double *xyz, int nk, double *B);
double mgTop(const Level &L, int steps);
struct Ties { Buf w; double *sw() { return w.p; } int *beg = nullptr, *cnt = nullptr, *si = nullptr; float *st = nullptr; uint8_t *lone = nullptr; i64 total = 0; void size(const Level &L); };
void mgStrong(const Level &L, double theta, Ties &T);
i64 mgAggregate(i64 nu, const Ties &T, int *g);
void mgMembers(i64 nu, i64 na, const int *g, int *ms, int *ls);
i64 mgTies(const Level &L, int steps, double &theta, double &top, int *g, int *ms, int *ls);  /* mgTop beside the three above, trying weaker ties when the level hardly shrinks. Returns how many aggregates */
void mgTentative(const Level &L, i64 na, const int *ms, const int *ls, double *Q, double *R);
void mgReach(const Level &L, const int *g, i64 na, int *lp);                                 /* row lengths of the smoothed transfer P, in blocks */
void mgSmooth(const Level &L, const int *g, i64 na, const double *Q, double w, const Ell &P); /* fills P, laid out for those */
void mgTriple(const Level &L, i64 na, const Ell &P, Out &o);                                  /* P'AP as Pairs, and len, the row lengths of the whole in blocks */
void mgCoarse(Level &C);                                                                      /* A, D, S and held of a level from its pairs */
void mgTurn(const Ell &P, i64 na, int cb, Out &o);                                            /* which entries of P belong to an aggregate: at, k; lr: row lengths of the transpose */
void mgTranspose(const Ell &P, i64 na, int cb, const int *at, const double *k, const Ell &R);
bool mgDense(const Level &L, float *inv);

/* the processor's share of a solve on the card (Session.solve in js/gpu.js), n equations at a time: f(pos) = r / g; z = s d(pos), returns z.q; p = z + b p, returns p.r;
   x += a p and r -= a q, returns r.r; r = b - q, returns r.r */
void mgLoad(i64 n, const double *r, const uint32_t *pos, double g, float *f);
double mgTake(i64 n, const float *d, const uint32_t *pos, double s, double *z, const double *q);
double mgAim(i64 n, const double *z, double b, double *p, const double *r);
double mgMove(i64 n, double a, const double *p, const double *q, double *x, double *r);
double mgLess(i64 n, const double *b, const double *q, double *r);

/* ---------- the parts compiled twice, plain and with AVX2 (mg_impl.h). No library templates in there: the linker may keep either copy. ---------- */
struct Ints { int *p = nullptr; i64 n = 0; int *need(i64 m); /* grows, keeps what is there, fills the rest with -1 */ ~Ints() { bigFree(p); } Ints() {} Ints(const Ints &) = delete; Ints &operator=(const Ints &) = delete; };
struct Bag { /* scratch of one thread */
  Buf T, H, W, P, bits; Ints seen, list, tab, hi, hj, js, lc, pr, id, glob, find; i64 mask = 0, nnz = 0, cap = 0, ng = 0; bool flat = true;
  void open(); void wider(i64 hs); void rehash();
};
double *more(Buf &b, i64 used, i64 want);
struct FineJob { const Shape *S; const int *ptr, *idx; const double *a; double scale; const Level *L; };
struct SmoothJob { const Level *L; const int *g; const double *Q; double w; const Ell *P; };
struct TripleJob { const Level *L; const Ell *P; };
struct MgKern {
  double (*mul)(const Ell &A, const double *D, const double *x, double *y, i64 s0, i64 s1);              /* y = A x on slices s0 .. s1-1, returns x.y there. x needs one spare number behind it */
  double (*relax)(const Level &L, double a, const double *q, double *r, double *z, i64 r0, i64 r1);     /* r -= a q, z = I r, returns r.z */
  void (*fine)(const FineJob &F, i64 s0, i64 s1);
  void (*pull)(const Ell &A, const double *g, double *w, i64 s);                                         /* how hard every entry of a slice pulls: sum Vij^2 gi gj */
  void (*smooth)(const SmoothJob &J, Bag &W, i64 u0, i64 u1);
  void (*triple)(const TripleJob &J, Bag &W, i64 r0, i64 r1);
  void (*plain)(int nk, const Bag &W, i64 s, double *v);
  void (*narrow)(const double *a, float *b, i64 n);
};
extern const MgKern mgBase, mgAvx2;
const MgKern &mgKern();
}  // namespace cw
