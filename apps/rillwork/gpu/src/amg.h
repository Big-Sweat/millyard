/* Multigrid hierarchy by pairwise aggregation, built on the CPU in the layout the kernels read. */
#ifndef MR_AMG_H
#define MR_AMG_H
#define MR_LEVELS 16
#define MR_SLICE 32
typedef struct {
  int levels;            /* number of levels, the finest is 0 */
  int n[MR_LEVELS];      /* rows */
  int r0[MR_LEVELS + 1]; /* first row; levels start on multiples of 32 */
  int e0[MR_LEVELS + 1]; /* first stored entry */
  int rows, entries, lists;
  int *sp, *col; /* slices and column numbers (rows of the shared numbering) */
  int *map;      /* level 0: where the value of an entry comes from in the caller's array, or -1 */
  int *gp, *gi;  /* coarser levels: list of finer entries that add up to an entry */
  int *agg, *cp; /* coarse row of a row; first fine row of a coarse row */
  int *perm;     /* level 0: caller's number of a row */
} Hier;
int hier_build(Hier *h, int n, const int *ia, const int *ja, const double *a); /* 0, or -1 when out of memory */
void hier_free(Hier *h);
#endif
