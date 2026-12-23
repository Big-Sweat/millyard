/* Cribwork native engine: threaded products with a sparse symmetric matrix, conjugate gradients, and vector work for the eigenvalue solver. */
#pragma once
#include <memory>
#include <vector>
#include "kern.h"
#include "pool.h"
namespace cw {
struct Cg;
/* lower columns of js/la.js: idx[ptr[j]] == j comes first */
struct Pattern {
  i64 n = 0; std::vector<int> ptr, idx, run; /* run[j]: how many columns from j on share one row list (dofs of a node) */
  std::vector<double> over; std::vector<i64> cut, top; int T = 0;
  std::shared_ptr<Cg> cg;
  void init();
  void mul(const double *a, const double *x, double *y);
};
double vdot(i64 n, const double *a, const double *b);
/* c[k] = v[k] . w ;  w += sign * sum c[k] v[k] ;  x[j] = sum_k C[k*m + j] v[k] */
void mdot(i64 n, i64 k, const double *const *v, const double *w, double *c);
void maxpy(i64 n, i64 k, const double *const *v, const double *c, double sign, double *w);
void lincomb(i64 n, i64 k, i64 m, const double *const *v, const double *C, double *const *x);

/* conjugate gradients with an incomplete factor per thread-sized region of the model, plus a small coarse problem that joins the regions */
struct Cg {
  i64 n = 0, nb = 0; int b = 3, kind = 0; bool ok = false;           /* b: block size. kind: 0 incomplete factor, 1 diagonal */
  std::vector<int> pos;                                               /* equation -> place in the block vectors */
  std::vector<i64> ptr, dom, reach, pe; std::vector<int> idx, vmap;   /* vmap: entry of A -> place in val */
  std::vector<double> val, x, r, z, p, q, bb, over; std::vector<float> L, Di, t, sc;
  /* coarse problem: each group of nodes moves as a rigid body (as a shifted block when positions are not known) */
  int modes = 0; i64 na = 0; std::vector<int> agg, mem, memAt; std::vector<double> way, sac, cr; std::shared_ptr<class Ldl> coarse; bool geo = false;
  void groups(const int *node, const unsigned char *dir, const double *xyz);
  void coarsen();
  void lift(const double *r, double *z);
  double rz = 0, bn = 1, res = 0; i64 it = 0; bool stuck = false;
  void structure(const Pattern &P);
  void values(const Pattern &P, const double *a);
  bool precond(int kind);
  void apply(const double *x, double *y, double *xy);
  void smooth(const double *r, double *z);
  void start(const double *b, const double *x0);
  i64 run(i64 steps, double tol, double *hist);
  void answer(double *x);
};
}  // namespace cw
