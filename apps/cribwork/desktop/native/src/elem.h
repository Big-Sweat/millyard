/* Cribwork native engine: matrices of whole blocks of linear solids and shells. js/elements.js makes the tables and stays the reference; elem_impl.h
   repeats its arithmetic step by step on four elements at a time, once for plain x64 or arm64 and once for AVX2, with the same bits either way. */
#pragma once
#include "ldl.h"
namespace cw {
struct Table { int n = 0; const double *N = nullptr, *dN = nullptr, *w = nullptr, *p = nullptr; };  /* shape functions at the points of a rule */
struct Elem {
  int npe = 0, nd = 3, im = 0, vol = 0; bool brick20 = false; double keep = 0, rho = 0, D[36];
  /* shells, six unknowns a node: thickness, distance from the nodes to the middle surface, transverse shear moduli */
  bool ortho = false; double th = 0, arm = 0, g1 = 0, g2 = 0;
  Table k, c, full, m, s;   /* rule for the stiffness, centre point, exact rule of the 20-node brick, mass, points stresses are taken at */
  const double *fit = nullptr; /* from those points to the nodes */
};
enum { STIFF = 0, MASS = 1, LUMPED = 2 };
/* a += scale * f * matrix, for every element of a block. Equations below 0 are left out */
struct AddJob { const Elem *E; int kind; const double *X; const int *conn; i64 ne; const int *eq, *ptr, *idx; i64 n; double *a; const double *scale; double f; };
struct MulJob { const Elem *E; int kind; const double *X; const int *conn; i64 ne; const int *dofs; const double *v; double *out; i64 nf; };
/* u: three per node. Stress and strain at the element nodes, six each, as float or double */
struct StressJob { const Elem *E; const double *X; const int *conn; i64 ne; const double *u; float *sf, *ef; double *sd, *ed; };
struct Law { /* a material as TR.mat.prep leaves it */
  int model = 0; /* 0 elastic, 1 plastic, 2 orthotropic, 3 rubber */
  double G = 0, K = 0; const double *pe = nullptr, *ps = nullptr, *ph = nullptr; int np = 0; bool kin = false, soft = false, ogden = false; double Kb = 0, a1 = 0, mu1 = 0, C30 = 0, C[5]; const double *D = nullptr;
};
/* one look at a nonlinear block of solids. u: all unknowns; h0, h1: history before and after, ns numbers an element; T: temperature per node or null. f += forces.
   With a: tangent added to the matrix, and kg += tangent * push */
struct NlJob {
  const Elem *E; const Law *law; bool large; int at, ns; double alpha, Tref; const double *X; const int *conn; i64 ne; const int *dofs; const double *u, *h0; double *h1; const double *T; double *f; i64 nf;
  const int *eq, *ptr, *idx; i64 n; double *a; const double *push; double *kg;
  const double *fit; const int *near; double *sig, *eps, *epeq; /* for the stress: from the points to the nodes, by a fit or from the nearest point */
};
/* -1, or the number of an element that is turned inside out; -2 = an element does not fit the pattern */
struct ElemKern { i64 (*add)(const AddJob &); i64 (*mul)(const MulJob &); i64 (*stress)(const StressJob &); i64 (*nonlinear)(const NlJob &); i64 (*stressNl)(const NlJob &); };
extern const ElemKern elemBase, elemAvx2;
}  // namespace cw
