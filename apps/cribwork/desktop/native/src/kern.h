/* Cribwork native engine: arithmetic kernels. kern_impl.h is compiled once per instruction set and the best table is picked at run time. */
#pragma once
#include <cstddef>
#include <cstdint>
namespace cw {
typedef int64_t i64;
struct Kern {
  const char *name;
  int W, MR, NR;        /* doubles per vector, rows and columns of the matrix-product kernel */
  double rate;          /* rough speed of one core, for time estimates */
  /* rows of B (n of length k, stride ldb) times the diagonal d, as panels of NR columns. cz: complex, n and k in doubles, d interleaved */
  void (*packB)(const double *B, i64 ldb, i64 n, i64 k, const double *d, int cz, double *o);
  /* T[row][col] -= A * packed. rowmap / colmap: where each row / column goes (null = consecutive). low >= 0: row i only needs columns 0 .. i + low */
  void (*update)(const double *A, i64 lda, i64 m, const double *pb, i64 n, i64 k, double *T, i64 ldt, const int *rowmap, const int *colmap, i64 low, int cz);
  /* X := X * inv(L)' * inv(D), L unit lower w*w with D on its diagonal, m rows. cz: sizes in complex numbers */
  void (*trsm)(const double *L, i64 ldl, i64 w, double *X, i64 ldx, i64 m, int cz);
  void (*mv)(const double *P, i64 ld, i64 m, i64 w, const double *y, double *o);        /* o = P y */
  void (*mtv)(const double *P, i64 ld, i64 m, i64 w, const double *z, double *y);       /* y -= P' z */
  void (*mvz)(const double *P, i64 ld, i64 m, i64 w, const double *y, double *o);
  void (*mtvz)(const double *P, i64 ld, i64 m, i64 w, const double *z, double *y);
  /* R right-hand sides side by side, R = W or 2W. out (or T) row i, a[i*rs + k*cs] */
  void (*mm)(const double *a, i64 rs, i64 cs, i64 m, i64 k, const double *b, double *T, int R);  /* T -= A b */
  void (*mtm)(const double *P, i64 ld, i64 m, i64 c, const double *x, double *Y, int R);          /* Y -= P' x */
  double (*dot)(i64 n, const double *a, const double *b);
  void (*axpy)(i64 n, double a, const double *x, double *y);
};
extern const Kern kernBase, kernAvx2, kernAvx512;
const Kern &kern();               /* the one in use */
int useKern(const char *name);    /* for tests */
bool hasAvx2();
/* blocks of a big product: KB inner length per pass, NB columns per pass and width of a block column, TB innermost triangle. All multiples of every NR */
enum { KB = 256, NB = 96, TB = 16 };
}  // namespace cw
