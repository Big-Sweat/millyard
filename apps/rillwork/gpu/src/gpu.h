/* Devices and linear systems on them. */
#ifndef MR_GPU_H
#define MR_GPU_H
#include "amg.h"
#include "ocl.h"
typedef struct {
  cl_device_id id;
  char key[176], name[128], vendor[64], driver[64], error[400];
  cl_ulong memory, max_alloc, local_mem;
  cl_uint units;
  int fp64, unified, gpu, state; /* state: 0 not opened, 1 ready, -1 failed */
  size_t max_wg, used;
  cl_context ctx;
  cl_command_queue q;
  cl_program prog, flow, gas, vec[3]; /* vec: the sweeps for 1, 2 and 4 components, built when first needed */
} Dev;
typedef struct {
  int cpu, nofp64, split, strict, apart; /* for tests: take CPU devices, hide fp64, cut each device into parts, warnings are errors, copy as if memory were separate */
  const char *lib;
} DevOptions;
extern Dev *mr_dev;
extern int mr_devs;
extern char mr_error[512];
int dev_list(const DevOptions *o); /* number of devices found, or -1 */
int dev_open(Dev *d);              /* 0 when the kernels are built */
cl_program dev_flow(Dev *d, int gas); /* the program of whole iterations, NULL when it could not be built. gas: with temperature and density of each cell */
int dev_vec(Dev *d, int which);    /* the same for the program of 1 << which components */
const char *cl_name(int code);
/* our own error numbers, beside those of OpenCL */
enum { MR_MEMORY = -1000, MR_NAN = -1001, MR_STUCK = -1002, MR_WRONG = -1003 };

typedef struct Sys Sys;
typedef struct {
  double iterations, residual, upload, iterate, download, check, launches, build, rounds, next;
} Stats;
Sys *sys_new(Dev *d, int n, int nnz);
void sys_free(Sys *s);
int sys_hierarchy(Sys *s, const int *ia, const int *ja, const double *a, int fine_only, Stats *st);
/* 0: solved, or stopped at max with a smaller residual; otherwise x is as it was. sym: conjugate gradients, else conjugate residuals */
int sys_solve(Sys *s, const int *ia, const int *ja, const double *a, const double *d, double *x, const double *b, double tol, int max, int sym, Stats *st);
/* nc = 1, 2 or 3 systems with one diagonally strong matrix; fresh: the matrix changed since the last call; first: sweeps before the first look;
   limits: NULL or {on, lo, hi, least}, bounds as factors of the old values and one plain lower bound */
int sys_relax(Sys *s, const int *ia, const int *ja, const double *a, const double *d, int nc, double *const *x, const double *const *b, double tol, int max, int fresh,
              int first, const double *limits, Stats *st);
size_t sys_bytes(const Sys *s);

/* A whole steady iteration on the card. Arrays come in the solver's own order, faces with the boundary last */
typedef struct Flow Flow;
typedef struct {
  int n, nInt, nf, nnz, model, two, vary, heat, comp, shock;                                                                       /* model 0 laminar, 1 SST, 2 Spalart-Allmaras */
  const int *owner, *neigh, *ia, *ja, *pO, *pN;                                                           /* mesh and matrix pattern */
  const unsigned char *skf, *kind;                                                                        /* skewed faces; kind of every boundary face */
  const double *rPx, *rPy, *rPz, *rNx, *rNy, *rNz, *Sx, *Sy, *Sz, *Sm, *gD, *fw, *sk, *M, *V, *half, *wd, *wth;
} FlowMesh;
#define FLOW_CELL 7  /* u v w p k e(nut) mut */
#define FLOW_FACE 2  /* md, share */
#define FLOW_BND 11  /* ub vb wb pb kb eb mw ws utau ys fixed-flux */
#define FLOW_OUT 32
Flow *flow_new(Dev *d, const FlowMesh *m, const double *table, int *err);
void flow_free(Flow *f);
/* C: 44 constants; Q: per boundary face pressure, intensity, ratio, slip (nb each, one after the other) */
int flow_put(Flow *f, const double *C, const double *Q, const double *const *cell, const double *const *face, const double *const *bnd);
int flow_get(Flow *f, double *const *cell, double *const *face, double *const *bnd, double *const *grad);
/* the rest of a case with temperature. X: per boundary face temperature given, h, outside temperature, heat mode, velocity given (3).
   cell: T, density, viscosity, volume over momentum diagonal; bnd: T, density, viscosity, conductivity / cp, heat flux, what is given; G: slope of T or NULL. rf: density on inner faces */
int flow_heat_put(Flow *f, const double *X, const double *const *cell, const double *const *bnd, const double *G);
int flow_heat_get(Flow *f, double *const *cell, double *const *bnd, double *G, double *rf);
double flow_bytes(const Flow *f);
int flow_walls(Flow *f, double *const *out);
int flow_peek(Flow *f, int id, int wide, double *out);
int flow_step(Flow *f, int refresh, double tol, double *out);
#endif
