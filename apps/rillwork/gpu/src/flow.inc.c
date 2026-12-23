/* A whole steady iteration on one device, part of sys.c. The order of the steps is that of iterate() in solver.js. */
enum {
  F_E1, F_E2, F_E3, F_E4, F_TP, F_C1, F_C2, F_C3, F_BP, F_BO, F_BA, F_BR, F_BK, F_BQ, F_TAB, F_CON, /* mesh and constants */
  F_U, F_V, F_W, F_P, F_K, F_E, F_PC, F_MUT, F_MD, F_SH,                                             /* fields of cells and faces */
  F_BU, F_BT, F_BW, F_BPR, F_BF, F_BF2,                                                              /* boundary */
  F_GU, F_GV, F_GW, F_GP, F_GM, F_GS, F_GA, F_D4, F_Q, F_SRC, F_RES, F_PART, F_HOLD, F_WALL, F_SUMS,
  F_T, F_GT, F_RM, F_RF, F_BX, F_BTE, F_BH, F_BM, /* with temperature or a gas */
  F_COUNT
};
/* places in F_RES, four floats each: 0 speed, 1 ranges, then sums */
enum { R_MOM = 2, R_CONT, R_INFLOW, R_OMEGA, R_K, R_FIRST_U, R_LAST_U, R_FIRST_E, R_LAST_E, R_FIRST_K, R_LAST_K, R_HEAT, R_HELD, R_COUNT };
struct Flow {
  Dev *d;
  Sys *r, *p; /* sweeps; pressure correction */
  int vary, heat, comp, shock, warm; /* density and viscosity per cell; temperature; gas; shock limiter; steps the temperature solve took last */
  unsigned char *kind;
  cl_program prog;
  cl_kernel add_t;
  int n, nb, nInt, entries, nnz, model, closed, have, err, made, age, exact, sweeps[3], *bf, *fpos, *perm, *fia, *fja, *place;
  double first, last;
  cl_mem m[F_COUNT];
  size_t size[F_COUNT];
  cl_kernel check; /* sum of a buffer */
  size_t check_local;
  List lead, bc, bc0, grads, flux, mat, even, after, level, turb1, turb2, turb3, walls, heat1, heat2, sums_u, sums_e, sums_k;
  cl_kernel take, add_u[2], add_e[2], add_k[2];
  size_t add_l[6];
  float C[44];
  double unit; /* the density in single precision over the real one: mass fluxes on the card are in its own density, so that inlets and inner faces agree */
};
static void f_buf(Flow *f, int id, size_t bytes) {
  if (f->err) return;
  if (bytes < 64) bytes = 64;
  if (bytes > f->d->max_alloc || f->d->used + bytes > f->d->memory / 10 * 9) {
    f->err = CL_MEM_OBJECT_ALLOCATION_FAILURE;
    return;
  }
  f->m[id] = clCreateBuffer(f->d->ctx, CL_MEM_READ_WRITE, bytes, NULL, &f->err);
  if (!f->m[id]) {
    if (!f->err) f->err = CL_MEM_OBJECT_ALLOCATION_FAILURE;
    return;
  }
  f->size[id] = bytes;
  f->d->used += bytes;
}
static void f_write(Flow *f, int id, const void *p, size_t bytes) {
  if (!f->err && bytes) f->err = clEnqueueWriteBuffer(f->d->q, f->m[id], CL_TRUE, 0, bytes, p, 0, NULL, NULL);
}
/* a kernel of the flow program. r: buffer of the sweeps, p: of the pressure system, b: our own, g: our own that only the variant with a gas takes; the rest as
   in prepare() */
static cl_kernel f_prepare(Flow *f, const char *name, size_t *local, const char *sig, ...) {
  int e = f->err;
  *local = 1;
  if (e) return NULL;
  cl_kernel k = clCreateKernel(f->prog, name, &e);
  if (e || !k) {
    f->err = e ? e : CL_OUT_OF_HOST_MEMORY;
    return NULL;
  }
  size_t most = 0, want = WG;
  if (clGetKernelWorkGroupInfo(k, f->d->id, CL_KERNEL_WORK_GROUP_SIZE, sizeof most, &most, NULL) || !most) most = 1;
  if (most > f->d->max_wg) most = f->d->max_wg;
  while (want > most) want /= 2;
  *local = want ? want : 1;
  va_list ap;
  va_start(ap, sig);
  cl_uint a = 0;
  for (; *sig && !e; sig++, a++) {
    char c = *sig;
    if (c == 'g') {
      if (!f->vary) {
        (void)va_arg(ap, int);
        a--;
        continue;
      }
      c = 'b';
    }
    if (c == 'b' || c == 'r' || c == 'p') {
      const int id = va_arg(ap, int);
      const cl_mem *m = c == 'b' ? &f->m[id] : c == 'r' ? &f->r->m[id] : &f->p->m[id];
      e = *m ? clSetKernelArg(k, a, sizeof *m, m) : MR_STUCK;
    } else if (c == 'i') {
      const cl_uint v = va_arg(ap, cl_uint);
      e = clSetKernelArg(k, a, sizeof v, &v);
    } else if (c == 'f') {
      const float v = (float)va_arg(ap, double);
      e = clSetKernelArg(k, a, sizeof v, &v);
    } else e = clSetKernelArg(k, a, (size_t)va_arg(ap, int) * *local, NULL);
    if (e) snprintf(mr_error, sizeof mr_error, "%s argument %u: %s", name, a, cl_name(e));
  }
  va_end(ap);
  if (e) {
    clReleaseKernel(k);
    f->err = e;
    return NULL;
  }
  return k;
}
#define CHECKS 64
/* reads a buffer and compares its sum with the one the card finds. Twice different: MR_WRONG. */
static int f_read(Flow *f, int id, size_t bytes, void *to) {
  const cl_uint words = (cl_uint)(bytes / 4);
  if (!f->check) f->check = f_prepare(f, "f_check", &f->check_local, "bbli", id, F_SUMS, 4, words);
  if (!f->check) return f->err ? f->err : MR_STUCK;
  for (int turn = 0; turn < 2; turn++) {
    cl_uint part[CHECKS], card = 0, here = 0;
    size_t g = CHECKS * f->check_local;
    int e = clEnqueueReadBuffer(f->d->q, f->m[id], CL_TRUE, 0, bytes, to, 0, NULL, NULL);
    if (!e) e = clSetKernelArg(f->check, 0, sizeof(cl_mem), &f->m[id]);
    if (!e) e = clSetKernelArg(f->check, 3, sizeof words, &words);
    if (!e) e = clEnqueueNDRangeKernel(f->d->q, f->check, 1, NULL, &g, &f->check_local, 0, NULL, NULL);
    if (!e) e = clEnqueueReadBuffer(f->d->q, f->m[F_SUMS], CL_TRUE, 0, sizeof part, part, 0, NULL, NULL);
    if (e) return e;
    for (int i = 0; i < CHECKS; i++) card += part[i];
    const unsigned char *w = to;
    for (cl_uint i = 0; i < words; i++) {
      cl_uint v;
      memcpy(&v, w + 4 * (size_t)i, 4);
      here += v;
    }
    if (here == card) return 0;
  }
  return MR_WRONG;
}
static void f_push(Flow *f, List *l, cl_kernel k, size_t n, size_t lo) {
  if (!k) return;
  if (l->n >= MAXCALLS) {
    clReleaseKernel(k);
    f->err = CL_OUT_OF_HOST_MEMORY;
    return;
  }
  l->c[l->n++] = (Call){k, (n + lo - 1) / lo * lo, lo};
}
#define FK(list, name, count, ...) \
  do { \
    size_t lo_; \
    cl_kernel k_ = f_prepare(f, name, &lo_, __VA_ARGS__); \
    f_push(f, list, k_, (size_t)(count), lo_); \
    last_local = lo_; \
  } while (0)
/* sums of the kernel launched just before, one group per last_local rows */
#define FT(list, count, slot) \
  do { \
    size_t lo_; \
    const cl_uint ng_ = (cl_uint)(((size_t)(count) + last_local - 1) / last_local); \
    cl_kernel k_ = f_prepare(f, "f_total", &lo_, "bblii", F_PART, F_RES, 16, ng_, (cl_uint)(slot)); \
    f_push(f, list, k_, lo_, lo_); \
  } while (0)
static void f_run(Flow *f, const List *l) {
  for (int i = 0; i < l->n && !f->err; i++) f->err = clEnqueueNDRangeKernel(f->d->q, l->c[i].k, 1, NULL, &l->c[i].g, &l->c[i].l, 0, NULL, NULL);
}
static void f_plan(Flow *f) {
  const cl_uint n = (cl_uint)f->n, nb = (cl_uint)f->nb;
  size_t last_local = 1;
  const int sst = f->model == 1;
#define ROWS_ F_TP
#define G_ARGS B_SP, B_COL, F_TP, F_E2, F_E3, F_C1, F_C2, F_BP, F_BO, F_BR
#define GRAD(list, phi, phib, G, mode) FK(list, "f_grad", n, "rrbbbbbbbbbbbiii", G_ARGS, phi, phib, G, n, nb, (cl_uint)(mode))
#define GRADU(list, mode) FK(list, "f_gradu", n, "rrbbbbbbbbbbbbbbbbiii", G_ARGS, F_U, F_V, F_W, F_BU, F_RES, F_GU, F_GV, F_GW, n, nb, (cl_uint)(mode))
#define GRADL(list, phi, phib, G, span) FK(list, "f_gradl", n, "rrbbbbbbbbbbbbiii", G_ARGS, phi, phib, G, F_RES, n, nb, (cl_uint)(span))
#define CARRY(list, phi, G, phib, how) FK(list, "f_carry", nb, "bbbbbbbiig", F_BO, F_BR, F_BK, F_BQ, phi, G, phib, nb, (cl_uint)(how), F_BH)
  /* largest and smallest of up to three fields, for the limiters */
#define SPAN(list, a, b, to) \
  do { \
    size_t lo, l2; \
    cl_kernel probe = f_prepare(f, "f_range", &lo, "bbbblii", a, b, a, F_PART, 16, n, 1u); \
    if (probe) clReleaseKernel(probe); \
    const cl_uint K = (cl_uint)(((size_t)n + lo * GROUPS - 1) / (lo * GROUPS)), ng = (cl_uint)(((size_t)n + lo * K - 1) / (lo * K)); \
    cl_kernel k = f_prepare(f, "f_range", &lo, "bbbblii", a, b, a, F_PART, 16, n, K); \
    f_push(f, list, k, (size_t)ng * lo, lo); \
    k = f_prepare(f, "f_span", &l2, "bbblii", F_PART, F_RES, F_CON, 16, ng, (cl_uint)(to)); \
    f_push(f, list, k, l2, l2); \
  } while (0)
#define PROPS(list, al) FK(list, "f_props", n, "bbbbif", F_P, F_T, F_RM, F_CON, n, (double)(al))
#define BC(list, part) \
  if (f->vary) \
    FK(list, "f_bcg", nb, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbiii", F_BO, F_BA, F_BR, F_BK, F_BQ, F_BX, F_BU, F_BT, F_BW, F_BPR, F_BTE, F_BH, F_BM, F_U, F_V, F_W, F_P, F_T, F_K, \
       F_E, F_MUT, F_RM, F_GP, F_GT, F_D4, F_CON, F_RES, F_TAB, nb, (cl_uint)f->model, (cl_uint)(part)); \
  else FK(list, "f_bc", nb, "bbbbbbbbbbbbbbbbbbbbiii", F_BO, F_BA, F_BR, F_BK, F_BQ, F_BU, F_BT, F_BW, F_BPR, F_U, F_V, F_W, F_P, F_K, F_E, F_MUT, F_GP, F_CON, F_RES, F_TAB, \
     nb, (cl_uint)f->model, (cl_uint)(part))
  BC(&f->bc, 1);
  BC(&f->bc0, 0);
  /* pressure and velocity gradients, momentum */
  if (!f->shock) GRAD(&f->walls, F_P, F_BPR, F_GP, 0); /* with shocks the limited slope of the last iteration stands there */
  FK(&f->walls, "f_wall", nb, "bbbbbbbbi", F_BO, F_BR, F_U, F_V, F_W, F_P, F_GP, F_WALL, nb);
  if (f->heat) SPAN(&f->lead, F_P, F_T, 1);
  if (f->shock) {
    GRADL(&f->lead, F_P, F_BPR, F_GP, 1);
    CARRY(&f->lead, F_P, F_GP, F_BPR, 2);
  } else {
    GRAD(&f->lead, F_P, F_BPR, F_GP, 0);
    CARRY(&f->lead, F_P, F_GP, F_BPR, 2);
    GRAD(&f->lead, F_P, F_BPR, F_GP, 0);
  }
  {
    size_t lo, l2;
    cl_kernel probe = f_prepare(f, "f_range", &lo, "bbbblii", F_U, F_V, F_W, F_PART, 16, n, 1u);
    if (probe) clReleaseKernel(probe);
    const cl_uint K = (cl_uint)(((size_t)n + lo * GROUPS - 1) / (lo * GROUPS)), ng = (cl_uint)(((size_t)n + lo * K - 1) / (lo * K));
    cl_kernel k = f_prepare(f, "f_range", &lo, "bbbblii", F_U, F_V, F_W, F_PART, 16, n, K);
    f_push(f, &f->lead, k, (size_t)ng * lo, lo);
    k = f_prepare(f, "f_range2", &l2, "bbbli", F_PART, F_RES, F_CON, 16, ng);
    f_push(f, &f->lead, k, l2, l2);
    if (f->vary) {
      FK(&f->lead, "f_speedb", nb, "bbli", F_BU, F_PART, 16, nb);
      k = f_prepare(f, "f_speedb2", &l2, "bbli", F_PART, F_RES, 16, (cl_uint)(((size_t)nb + last_local - 1) / last_local));
      f_push(f, &f->lead, k, l2, l2);
    }
  }
  GRADU(&f->lead, f->C[4] > 0);
  if (f->vary && f->C[30] > 0) PROPS(&f->lead, 1.0);
  FK(&f->lead, "f_force", n, "rrbbbbbbbbbbbbiig", B_SP, B_COL, F_TP, F_E1, F_E2, F_E3, F_C1, F_BP, F_BO, F_BA, F_P, F_BPR, F_GP, F_GM, n, nb, F_CON);
  FK(&f->lead, "f_mom", n, "rrbbbbbbbbbbbbbbbbbbbbbbbbrrrrrbbliig", B_SP, B_COL, F_TP, F_E1, F_E2, F_E3, F_C1, F_C2, F_BP, F_BO, F_BA, F_BR, F_BK, F_BU, F_BW, F_U, F_V, F_W,
     F_GU, F_GV, F_GW, F_GM, F_MUT, F_MD, F_CON, F_RES, B_VAL, B_S, B_DI, B_VB, B_VX, F_D4, F_PART, 16, n, nb, F_RM);
  FT(&f->lead, n, R_MOM);
  for (int i = 0; i < 2; i++) f->add_u[i] = f_prepare(f, "f_addu", &f->add_l[i], "rbbbi", i ? B_VY : B_VX, F_U, F_V, F_W, n);
  /* flux and pressure matrix */
#define FLUXB(list, what) FK(list, "f_fluxb", nb, "bbbbbbbbbbbbbbiig", F_BO, F_BA, F_BR, F_BK, F_BU, F_BT, F_BPR, F_U, F_V, F_W, F_P, F_GM, F_D4, F_CON, nb, (cl_uint)(what), F_BM)
  if (f->comp) { /* slope of the density, in places that are free until the pressure is solved */
    FK(&f->flux, "f_dense", n, "bbi", F_RM, F_PC, n);
    FK(&f->flux, "f_dense", nb, "bbi", F_BM, F_BF, nb);
    SPAN(&f->flux, F_PC, F_PC, 3);
    GRADL(&f->flux, F_PC, F_BF, F_GS, 3);
  }
  FK(&f->flux, "f_flux", n, "rrbbbbbbbbbbbbbbbbbiggg", B_SP, B_COL, F_TP, F_E1, F_E2, F_E3, F_E4, F_U, F_V, F_W, F_P, F_GU, F_GV, F_GW, F_GM, F_D4, F_SH, F_CON, F_MD, n, F_RM, F_GS,
     F_RF);
  if (f->vary) {
    FK(&f->flux, "f_openb", nb, "bbbbbbbbbbbbbbbbbbbi", F_BO, F_BA, F_BR, F_BK, F_BQ, F_BX, F_BU, F_BT, F_BPR, F_BTE, F_BH, F_BM, F_U, F_V, F_W, F_P, F_GM, F_D4, F_CON, nb);
    FK(&f->flux, "f_pmatg", n, "rrbbbbbbbbbbbbbbbbpppblii", B_SP, B_COL, F_TP, F_E1, F_E2, F_BP, F_BO, F_BA, F_BR, F_BK, F_BU, F_BH, F_BM, F_D4, F_T, F_MD, F_RF, F_CON, B_AU, B_SU,
       B_RU, F_PART, 16, n, nb);
  } else {
    FLUXB(&f->flux, 0);
  FK(&f->flux, "f_pmat", n, "rrbbbbbbbbbbbpppblii", B_SP, B_COL, F_TP, F_E1, F_E2, F_BP, F_BO, F_BA, F_BK, F_BU, F_D4, F_MD, F_CON, B_AU, B_SU, B_RU, F_PART, 16, n, nb);
  }
  FT(&f->flux, n, R_CONT);
  FK(&f->even, "f_even", n, "pbii", B_RU, F_RES, n, (cl_uint)R_CONT);
  /* correction */
  FK(&f->after, "f_take", n, "pbifi", B_OUT, F_PC, n, 1.0, (cl_uint)(f->closed ? (int)f->C[12] : -1));
  f->take = f->after.n ? f->after.c[0].k : NULL;
  CARRY(&f->after, F_PC, F_GS, F_BF, 0);
  GRAD(&f->after, F_PC, F_BF, F_GS, 0);
  CARRY(&f->after, F_PC, F_GS, F_BF, 1);
  GRAD(&f->after, F_PC, F_BF, F_GS, 0);
  if (f->vary) {
    FK(&f->after, "f_correctg", n, "rrbbbbbbbbbbbbbbi", B_SP, B_COL, F_TP, F_E1, F_E2, F_PC, F_GS, F_D4, F_T, F_RF, F_CON, F_MD, F_U, F_V, F_W, F_P, n);
    FK(&f->after, "f_correctbg", nb, "bbbbbbbbbbbbli", F_BO, F_BA, F_BR, F_BK, F_BU, F_BH, F_BM, F_PC, F_T, F_D4, F_CON, F_PART, 16, nb);
  } else {
    FK(&f->after, "f_correct", n, "rrbbbbbbbbbbbbi", B_SP, B_COL, F_TP, F_E1, F_E2, F_PC, F_GS, F_D4, F_CON, F_MD, F_U, F_V, F_W, F_P, n);
  FK(&f->after, "f_correctb", nb, "bbbbbbbbli", F_BO, F_BA, F_BK, F_BU, F_PC, F_D4, F_CON, F_PART, 16, nb);
  }
  FT(&f->after, nb, R_INFLOW);
  if (f->closed) {
    FK(&f->after, "f_level", 1, "bbiii", F_P, F_HOLD, n, (cl_uint)f->C[12], 0u);
    FK(&f->after, "f_level", n, "bbiii", F_P, F_HOLD, n, (cl_uint)f->C[12], 1u);
  }
  FK(&f->after, "f_share", n, "rrbbbbbbbbbbbbbig", B_SP, B_COL, F_TP, F_E1, F_E2, F_E4, F_U, F_V, F_W, F_GU, F_GV, F_GW, F_MD, F_CON, F_SH, n, F_RF);
  FLUXB(&f->after, 1);
  if (f->comp && f->C[40] > 0) {
    FK(&f->after, "f_bound", n, "bbbbbbli", F_U, F_V, F_W, F_T, F_CON, F_PART, 16, n);
    const cl_uint ng = (cl_uint)(((size_t)n + last_local - 1) / last_local);
    size_t lo;
    cl_kernel k = f_prepare(f, "f_bound2", &lo, "bblii", F_PART, F_RES, 16, ng, (cl_uint)R_HELD);
    f_push(f, &f->after, k, lo, lo);
  }
  if (f->heat) {
    if (f->C[36] > 0) FK(&f->heat1, "f_foot", nb, "bbbbbi", F_BO, F_BA, F_BR, F_GT, F_BH, nb);
    if (f->C[4] > 0) GRADL(&f->heat1, F_T, F_BTE, F_GT, 2);
    else GRAD(&f->heat1, F_T, F_BTE, F_GT, 0);
    FK(&f->heat1, "f_heat", n, "rrbbbbbbbbbbbbbbbbbbbbbbbbbbbbpppblii", B_SP, B_COL, F_TP, F_E1, F_E2, F_E3, F_C1, F_BP, F_BO, F_BA, F_BR, F_BK, F_BX, F_BU, F_BW, F_BTE, F_BH, F_U,
       F_V, F_W, F_T, F_GT, F_GU, F_GV, F_GW, F_MUT, F_RM, F_D4, F_MD, F_CON, B_AU, B_SU, B_RU, F_PART, 16, n, nb);
    FT(&f->heat1, n, R_HEAT);
    FK(&f->heat2, "f_addh", n, "pbbif", B_OUT, F_T, F_CON, n, 1.0);
    f->add_t = f->heat2.n ? f->heat2.c[0].k : NULL;
    if (f->C[36] > 0) FK(&f->heat2, "f_twall", nb, "bbbbbbbbbi", F_BO, F_BA, F_BR, F_BK, F_BX, F_BH, F_T, F_BTE, F_CON, nb);
    BC(&f->heat2, 1);
    if (f->comp) {
      PROPS(&f->heat2, f->C[28]);
      BC(&f->heat2, 1);
    }
  }
  /* turbulence */
  if (f->model) {
    const cl_uint first = sst ? 1u : 2u;
#define SCAL(list, phi, which, al, slot) \
  FK(list, "f_scal", n, "rrbbbbbbbbbbbbbbbbbbbbbrrrrrbliiiffg", B_SP, B_COL, F_TP, F_E1, F_E2, F_E3, F_C1, F_C3, F_BP, F_BO, F_BA, F_BR, F_BK, F_BU, F_BT, phi, F_E, F_GS, F_SRC, F_Q, F_D4, \
     F_MD, F_CON, B_VAL, B_S, B_DI, B_VB, B_VX, F_PART, 16, n, nb, (cl_uint)(which), (double)(al), (double)(f->C[15]), F_RM); \
  FT(list, n, slot)
    GRADU(&f->turb1, 0);
    FK(&f->turb1, "f_pick", nb, "bbii", F_BT, F_BF2, nb, 1u);
    GRAD(&f->turb1, F_E, F_BF2, F_GA, 0);
    if (sst) {
      FK(&f->turb1, "f_pick", nb, "bbii", F_BT, F_BF, nb, 0u);
      GRAD(&f->turb1, F_K, F_BF, F_GS, 0);
      FK(&f->turb1, "f_sst1", n, "rrbbbbbbbbbbbbbbbbbbbbbbbbiig", B_SP, B_COL, F_TP, F_E2, F_E3, F_C3, F_BP, F_BO, F_BA, F_BR, F_BK, F_BQ, F_BT, F_BW, F_K, F_E, F_MUT, F_GU, F_GV, F_GW,
         F_GS, F_GA, F_CON, F_TAB, F_Q, F_SRC, n, nb, F_RM);
    } else FK(&f->turb1, "f_sa1", n, "bbbbbbbbbig", F_E, F_C3, F_GU, F_GV, F_GW, F_GA, F_CON, F_Q, F_SRC, n, F_RM);
    GRAD(&f->turb1, F_E, F_BF2, F_GS, 2);
    SCAL(&f->turb1, F_E, first, f->C[16], R_OMEGA);
    for (int i = 0; i < 2; i++) f->add_e[i] = f_prepare(f, "f_adds", &f->add_l[2 + i], "rbbiif", i ? B_VY : B_VX, F_Q, F_E, n, first, sst ? 1e-12 : 0.0);
    if (sst) {
      FK(&f->turb2, "f_sst2", n, "bbbbbbig", F_Q, F_K, F_E, F_MUT, F_CON, F_SRC, n, F_RM);
      GRAD(&f->turb2, F_K, F_BF, F_GS, 2);
      SCAL(&f->turb2, F_K, 0, f->C[13], R_K);
      for (int i = 0; i < 2; i++) f->add_k[i] = f_prepare(f, "f_adds", &f->add_l[4 + i], "rbbiif", i ? B_VY : B_VX, F_Q, F_K, n, 0u, 1e-14);
    }
    FK(&f->turb3, "f_eddy", n, "bbbbbbiig", F_K, F_E, F_Q, F_C3, F_CON, F_MUT, n, (cl_uint)f->model, F_RM);
    BC(&f->turb3, 1);
  }
  f->made = !f->err;
}

/* the system in the pressure solver's buffers, residual already on the device: to tol of its norm. kind P_CG, or P_CR and P_CT (one-sided matrix); last: steps it took before */
static int f_solve(Flow *f, const int kind, int *last, const double tol, const int max, const double norm, double *its, double *left) {
  Sys *s = f->p;
  Plan *p = plan(s, kind);
  if (!p) return s->err ? s->err : MR_STUCK;
  const double scale = sqrt((double)f->n) / norm, goal = tol * sqrt((double)f->n);
  const float fs = (float)scale;
  arg(s, p->start.c[0].k, 8, sizeof fs, &fs);
  run(s, &p->setup);
  run(s, &p->start);
  if (kind != P_CG) forget(s);
  float S[8] = {0};
  double rn = INFINITY;
  int k = 0;
  while (k < max && !s->err) {
    if (kind != P_CG) direction(s, p, k);
    run(s, &p->iter);
    k++;
    if (k + 1 < *last && k < max) {
      if (!s->err) s->err = clFlush(s->d->q);
      continue;
    }
    if (!s->err) s->err = clEnqueueReadBuffer(s->d->q, s->m[B_S0], CL_TRUE, 0, sizeof S, S, 0, NULL, NULL);
    rn = sqrt((double)S[4]);
    if (s->err || !(rn < 1e18) || S[6] != 0 || rn <= goal) break;
  }
  *last = k;
  run(s, &p->finish);
  *its = k;
  *left = rn / sqrt((double)f->n);
  if (s->err) return s->err;
  if (!(rn < 1e18)) return MR_NAN;
  return *left < 0.5 ? 0 : MR_STUCK;
}
/* levels of the pressure system from the matrix as it stands on the device */
static int f_levels(Flow *f) {
  const size_t bytes = (size_t)f->entries * 4;
  float *v = malloc(bytes);
  double *a = malloc((size_t)f->nnz * sizeof(double));
  int e = v && a ? 0 : MR_MEMORY;
  if (!e) e = clEnqueueReadBuffer(f->d->q, f->p->m[B_AU], CL_TRUE, 0, bytes, v, 0, NULL, NULL);
  if (!e) {
    for (int k = 0; k < f->nnz; k++) a[k] = v[f->place[k]];
    f->p->closed = f->closed;
    e = levels_up(f->p, f->fia, f->fja, a, 0, f->place, NULL);
  }
  free(v);
  free(a);
  f->first = 0;
  f->age = 0;
  return e;
}
/* block sweeps on the system just assembled, then the change is added with add[] */
static void f_sweep(Flow *f, int kind, int which, cl_kernel *add, size_t *local, int r_first) {
  Sys *s = f->r;
  Plan *p = plan(s, kind);
  if (!p) {
    f->err = s->err ? s->err : CL_BUILD_PROGRAM_FAILURE;
    return;
  }
  const int m = f->exact ? 60 : f->sweeps[which];
  for (int i = 0; i < m && !s->err; i++) {
    launch(s, &p->iter.c[i & 1]);
    if (i && i < m - 1) continue; /* norms before the first and before the last sweep */
    launch(s, &p->iter.c[2]);
    if (!s->err) s->err = clEnqueueCopyBuffer(f->d->q, s->m[B_S0], f->m[F_RES], 0, (size_t)(r_first + (i ? 1 : 0)) * 16, 16, 0, NULL, NULL);
  }
  if (s->err) f->err = s->err;
  const size_t g = ((size_t)f->n + local[m & 1] - 1) / local[m & 1] * local[m & 1];
  if (!f->err) f->err = clEnqueueNDRangeKernel(f->d->q, add[m & 1], 1, NULL, &g, &local[m & 1], 0, NULL, NULL);
}
/* the temperature equation; it uses the levels and the memory of the pressure solver. out: |r| and its scale, steps, what the solve left */
static int f_temperature(Flow *f, const double tol, double *out) {
  float R[4];
  f_run(f, &f->heat1);
  if (!f->err) f->err = clEnqueueReadBuffer(f->d->q, f->m[F_RES], CL_TRUE, R_HEAT * 16, 16, R, 0, NULL, NULL);
  if (f->err) return f->err;
  out[0] = R[0];
  out[1] = R[1];
  out[2] = out[3] = 0;
  if (!(R[3] < 1e36f) || !(R[1] < 1e36f)) return MR_NAN;
  const double norm = sqrt(fmax(R[3], 0));
  float back = 0;
  int none = 0;
  if (norm > 1e-18 && R[0] > 1e-9f * R[1]) { /* an even temperature stays as it is */
    if (!f->p->ready) {
      const int e = f_levels(f);
      if (e) return e;
    }
    const int e = f_solve(f, f->exact ? P_CX : P_CT, f->exact ? &none : &f->warm, f->exact ? tol : 0.02, f->exact ? 90 : 12, norm, &out[2], &out[3]);
    if (e && !(e == MR_STUCK && out[3] < 1)) return e; /* any fall of the residual will do: the next iteration goes on from there */
    back = (float)(norm / sqrt((double)f->n));
  } else {
    float *z = calloc((size_t)f->n, 8);
    if (!z) return MR_MEMORY;
    f->err = clEnqueueWriteBuffer(f->d->q, f->p->m[B_OUT], CL_TRUE, 0, (size_t)f->n * 8, z, 0, NULL, NULL);
    free(z);
  }
  if (!f->err && f->add_t) f->err = clSetKernelArg(f->add_t, 4, sizeof back, &back);
  f_run(f, &f->heat2);
  return f->err;
}
/* one iteration. refresh: boundary values first. out: |r| u v w and their scale, continuity and its scale, omega (nut) and k likewise, speed, iterations of the
   pressure solve, what it left, sweeps u e k, ms */
int flow_step(Flow *f, int refresh, double tol, double *out) {
  const double t0 = now_ms();
  float R[4 * R_COUNT] = {0};
  if (f->err) return f->err;
  if (!f->made) f_plan(f);
  f->exact = tol < 1e-3; /* a comparison: solve well */
  if (refresh || f->comp) f_run(f, &f->bc);
  f_run(f, &f->lead);
  f_sweep(f, P_V4, 0, f->add_u, &f->add_l[0], R_FIRST_U);
  if (out[31] == 1) return f->err; /* tests stop here */
  f_run(f, &f->flux);
  if (!f->err) f->err = clEnqueueReadBuffer(f->d->q, f->m[F_RES], CL_TRUE, R_CONT * 16, 16, R, 0, NULL, NULL);
  if (f->err) return f->err;
  double norm = R[3], its = 0, left = 0;
  const double cont = R[0];
  if (f->closed) {
    norm -= (double)R[1] * R[1] / f->n;
    f_run(f, &f->even);
  }
  if (!(norm < 1e36) || !(cont < 1e36)) return f->err = MR_NAN;
  norm = sqrt(fmax(norm, 0));
  if (norm > 1e-18) {
    if (!f->p->ready || (f->age >= 40 && f->last > 1.3 * f->first + 1)) {
      const int e = f_levels(f);
      if (e) return f->err = e;
    }
    f->age++;
    const int kind = f->comp ? P_CR : P_CG, e = f_solve(f, kind, &f->p->expect[kind], tol, f->exact ? 90 : 45, norm, &its, &left);
    if (e) return f->err = e;
    f->last = its;
    f->first = f->first > 0 ? fmin(f->first, its) : its;
  } else { /* nothing to correct: a zero answer */
    float *z = calloc((size_t)f->n, 8);
    if (!z) return f->err = MR_MEMORY;
    f->err = clEnqueueWriteBuffer(f->d->q, f->p->m[B_OUT], CL_TRUE, 0, (size_t)f->n * 8, z, 0, NULL, NULL);
    free(z);
  }
  const float back = (float)(norm > 1e-18 ? norm / sqrt((double)f->n) : 0);
  if (!f->err && f->take) f->err = clSetKernelArg(f->take, 3, sizeof back, &back);
  f_run(f, &f->after);
  if (out[31] == 2) return f->err;
  if (!f->have) { /* from now on the share of the last flux is known */
    f->have = 1;
    f->C[14] = 1;
    f_write(f, F_CON, f->C, sizeof f->C);
  }
  int outlets = f->C[17] > 0;
  f_run(f, (f->model || outlets) && !f->comp ? &f->bc : &f->bc0);
  if (f->heat) {
    const int e = f_temperature(f, tol, &out[17]);
    if (e) return f->err = e;
  }
  if (f->model) {
    f_run(f, &f->turb1);
    f_sweep(f, P_V1, 1, f->add_e, &f->add_l[2], R_FIRST_E);
    if (f->model == 1) {
      f_run(f, &f->turb2);
      f_sweep(f, P_V1, 2, f->add_k, &f->add_l[4], R_FIRST_K);
    }
    f_run(f, &f->turb3);
  }
  if (!f->err) f->err = clEnqueueReadBuffer(f->d->q, f->m[F_RES], CL_TRUE, 0, sizeof R, R, 0, NULL, NULL);
  if (f->err) return f->err;
  /* sweeps for the next time: a good deal below the tolerance, one fewer; above it, more */
  for (int q = 0; q < (f->exact ? 0 : f->model == 1 ? 3 : f->model ? 2 : 1); q++) {
    const float *a = R + 4 * (R_FIRST_U + 2 * q), *b = a + 4;
    const double want = q ? 0.02 : 0.05;
    double worst = 0;
    for (int c = 0; c < (q ? 1 : 3); c++)
      if (a[c] > 0) worst = fmax(worst, sqrt((double)b[c] / a[c]));
    if (worst > 1.5 * want) f->sweeps[q] += worst > 6 * want ? 3 : 1;
    else if (worst < 0.4 * want) f->sweeps[q]--;
    if (f->sweeps[q] < 2) f->sweeps[q] = 2;
    if (f->sweeps[q] > 24) f->sweeps[q] = 24;
  }
  for (int c = 0; c < 4; c++) out[c] = R[4 * R_MOM + c];
  out[4] = cont;
  out[5] = R[4 * R_INFLOW];
  out[6] = R[4 * R_OMEGA];
  out[7] = R[4 * R_OMEGA + 1];
  out[8] = R[4 * R_K];
  out[9] = R[4 * R_K + 1];
  out[10] = R[0];
  out[11] = its;
  out[12] = left;
  for (int q = 0; q < 3; q++) out[13 + q] = f->sweeps[q];
  const int held = f->comp && f->C[40] > 0 && R[4 * R_HELD] > 0;
  out[21] = held ? R[4 * R_HELD] : 0; /* cells held at the highest speed or the lowest temperature, and the fastest of them */
  out[22] = held ? f->perm[(int)R[4 * R_HELD + 2]] : 0;
  out[16] = now_ms() - t0;
  for (int c = 0; c < 12; c++)
    if (!(fabs(out[c]) < 1e36)) return f->err = MR_NAN;
  return 0;
}
void flow_free(Flow *f) {
  if (!f) return;
  if (f->d->q) clFinish(f->d->q);
  if (f->check) clReleaseKernel(f->check);
  List *l[] = {&f->lead, &f->bc, &f->bc0, &f->flux, &f->even, &f->after, &f->turb1, &f->turb2, &f->turb3, &f->walls, &f->heat1, &f->heat2};
  for (size_t i = 0; i < sizeof l / sizeof *l; i++) list_clear(l[i]);
  for (int i = 0; i < 2; i++) {
    if (f->add_u[i]) clReleaseKernel(f->add_u[i]);
    if (f->add_e[i]) clReleaseKernel(f->add_e[i]);
    if (f->add_k[i]) clReleaseKernel(f->add_k[i]);
  }
  for (int i = 0; i < F_COUNT; i++)
    if (f->m[i]) {
      clReleaseMemObject(f->m[i]);
      f->d->used -= f->size[i];
    }
  sys_free(f->r);
  sys_free(f->p);
  free(f->bf);
  free(f->fpos);
  free(f->perm);
  free(f->fia);
  free(f->fja);
  free(f->place);
  free(f->kind);
  free(f);
}
static int by_owner(const void *a, const void *b) {
  const long long x = *(const long long *)a, y = *(const long long *)b;
  return (x > y) - (x < y);
}
Flow *flow_new(Dev *d, const FlowMesh *m, const double *table, int *err) {
  const int n = m->n, nb = m->nf - m->nInt;
  Flow *f = calloc(1, sizeof *f);
  Hier h;
  memset(&h, 0, sizeof h);
  *err = MR_MEMORY;
  if (!f) return NULL;
  f->d = d;
  f->n = n;
  f->nb = nb;
  f->nInt = m->nInt;
  f->nnz = m->nnz;
  f->model = m->model;
  f->vary = m->vary || m->heat || m->comp;
  f->heat = m->heat || m->comp;
  f->comp = m->comp;
  f->shock = m->shock;
  for (int q = 0; q < 3; q++) f->sweeps[q] = 5;
  if (d->max_wg < 16) {
    f->err = CL_BUILD_PROGRAM_FAILURE;
    goto end;
  }
  if (!(f->prog = dev_flow(d, f->vary))) {
    f->err = CL_BUILD_PROGRAM_FAILURE;
    goto end;
  }
  double *link = malloc((size_t)m->nnz * sizeof *link);
  int *at = malloc((size_t)m->nnz * sizeof *at), *inv = malloc((size_t)n * sizeof *inv), *face = malloc((size_t)m->nnz * sizeof *face);
  long long *key = malloc((size_t)(nb + 1) * sizeof *key);
  float *g = NULL;
  int *tp = NULL;
  if (!link || !at || !inv || !face || !key) goto tidy;
  for (int k = 0; k < m->nInt; k++) {
    link[m->pO[k]] = link[m->pN[k]] = -m->gD[k];
    face[m->pO[k]] = k;
    face[m->pN[k]] = ~k;
  }
  if (hier_build(&h, n, m->ia, m->ja, link)) goto tidy;
  if (h.levels < 2) {
    f->err = MR_STUCK;
    goto tidy;
  }
  const int E = f->entries = h.e0[1];
  f->perm = h.perm;
  h.perm = NULL;
  for (int i = 0; i < n; i++) inv[f->perm[i]] = i;
  f->r = sys_new(d, n, m->nnz);
  f->p = sys_new(d, n, E);
  if (!f->r || !f->p) goto tidy;
  f->p->kept = 5; /* fewer directions than usual: they are the largest single piece of memory */
  if ((f->err = levels_up(f->r, m->ia, m->ja, link, 1, NULL, NULL))) goto tidy;
  /* entries: geometry turned outward, and the place of the owner's entry */
  g = malloc((size_t)(E > n ? E : n) * 16);
  tp = malloc((size_t)E * sizeof *tp);
  f->fia = calloc((size_t)n + 1, sizeof(int));
  f->fja = malloc((size_t)m->nnz * sizeof(int));
  f->place = malloc((size_t)m->nnz * sizeof(int));
  f->fpos = malloc((size_t)(m->nInt + 1) * sizeof(int));
  f->bf = malloc((size_t)(nb + 1) * sizeof(int));
  f->kind = malloc((size_t)nb + 1);
  if (!f->kind) goto tidy;
  if (!g || !tp || !f->fia || !f->fja || !f->place || !f->fpos || !f->bf) goto tidy;
  for (int p = 0; p < E; p++)
    if (h.map[p] >= 0) at[h.map[p]] = p;
  for (int k = 0; k < m->nInt; k++) f->fpos[k] = at[m->pO[k]];
  for (int p = 0; p < E; p++) {
    const int k = h.map[p];
    tp[p] = k < 0 ? (-2147483647 - 1) : face[k] >= 0 ? p : ~f->fpos[~face[k]];
  }
  int q = 0;
  for (int i = 0; i < n; i++) {
    for (int o = h.sp[i / MR_SLICE] + i % MR_SLICE; o < h.sp[i / MR_SLICE + 1]; o += MR_SLICE)
      if (h.map[o] >= 0) {
        f->fja[q] = h.col[o];
        f->place[q++] = o;
      }
    f->fia[i + 1] = q;
  }
  const struct {
    int id;
    const double *own[4], *far[4];
  } geo[4] = {{F_E1, {m->Sx, m->Sy, m->Sz, m->gD}, {m->Sx, m->Sy, m->Sz, m->gD}},
              {F_E2, {m->rPx, m->rPy, m->rPz, m->fw}, {m->rNx, m->rNy, m->rNz, m->fw}},
              {F_E3, {m->rNx, m->rNy, m->rNz, NULL}, {m->rPx, m->rPy, m->rPz, NULL}},
              {F_E4, {NULL, NULL, NULL, NULL}, {NULL, NULL, NULL, NULL}}};
  for (int w = 0; w < 4; w++) {
    memset(g, 0, (size_t)E * 16);
    for (int p = 0; p < E; p++) {
      const int k = h.map[p];
      if (k < 0) continue;
      const int own = face[k] >= 0, c = own ? face[k] : ~face[k];
      if (w == 3) {
        if (own && m->skf[c]) {
          for (int x = 0; x < 3; x++) g[4 * p + x] = (float)m->sk[3 * c + x];
          g[4 * p + 3] = 1;
        }
        continue;
      }
      for (int x = 0; x < 4; x++) {
        const double *v = own ? geo[w].own[x] : geo[w].far[x];
        double t = v ? v[c] : 0;
        if (!own && !w && x < 3) t = -t;
        if (!own && w == 1 && x == 3) t = 1 - t;
        g[4 * p + x] = (float)t;
      }
    }
    f_buf(f, geo[w].id, (size_t)E * 16);
    f_write(f, geo[w].id, g, (size_t)E * 16);
  }
  f_buf(f, F_TP, (size_t)E * 4);
  f_write(f, F_TP, tp, (size_t)E * 4);
  /* cells */
  for (int w = 0; w < 3; w++) {
    for (int i = 0; i < n; i++) {
      const int c = f->perm[i];
      const double *M = m->M + 6 * (size_t)c;
      const double v[3][4] = {{M[0], M[1], M[2], m->V[c]}, {M[3], M[4], M[5], m->half[c]}, {m->wd ? m->wd[c] : 1, m->wth ? m->wth[c] : 1, 0, 0}};
      for (int x = 0; x < 4; x++) g[4 * i + x] = (float)v[w][x];
    }
    f_buf(f, F_C1 + w, (size_t)n * 16);
    f_write(f, F_C1 + w, g, (size_t)n * 16);
  }
  /* boundary faces, by cell */
  for (int b = 0; b < nb; b++) key[b] = (long long)inv[m->owner[m->nInt + b]] << 32 | (unsigned)b;
  qsort(key, (size_t)nb, sizeof *key, by_owner);
  int *bp = tp; /* large enough: a cell has at least one entry */
  if (E < n) goto tidy;
  for (int i = 0; i < n; i++) bp[i] = -1;
  for (int b = nb - 1; b >= 0; b--) {
    f->bf[b] = (int)(key[b] & 0xffffffff);
    bp[key[b] >> 32] = b;
  }
  f_buf(f, F_BP, (size_t)n * 4);
  f_write(f, F_BP, bp, (size_t)n * 4);
  int *bo = malloc((size_t)(nb + 1) * 4);
  float *bg = malloc((size_t)(nb + 1) * 16);
  if (bo && bg) {
    for (int b = 0; b < nb; b++) bo[b] = (int)(key[b] >> 32);
    f_buf(f, F_BO, (size_t)nb * 4);
    f_write(f, F_BO, bo, (size_t)nb * 4);
    for (int w = 0; w < 2; w++) {
      for (int b = 0; b < nb; b++) {
        const int c = m->nInt + f->bf[b];
        const double v[2][4] = {{m->Sx[c], m->Sy[c], m->Sz[c], m->gD[c]}, {m->rPx[c], m->rPy[c], m->rPz[c], m->Sm[c]}};
        for (int x = 0; x < 4; x++) bg[4 * b + x] = (float)v[w][x];
      }
      f_buf(f, F_BA + w, (size_t)nb * 16);
      f_write(f, F_BA + w, bg, (size_t)nb * 16);
    }
    for (int b = 0; b < nb; b++) {
      bg[4 * b] = bg[4 * b + 1] = bg[4 * b + 2] = 0;
      const int kind = f->kind[b] = m->kind[f->bf[b]];
      bg[4 * b + 3] = (float)kind;
      if (kind == 2 || kind == 4 || kind == 6) f->closed--;
    }
    f->closed = f->closed == 0;
    f_buf(f, F_BK, (size_t)nb * 16);
    f_write(f, F_BK, bg, (size_t)nb * 16);
  } else f->err = MR_MEMORY;
  free(bo);
  free(bg);
  float tab[132] = {0};
  if (table)
    for (int i = 0; i < 132; i++) tab[i] = (float)table[i];
  f_buf(f, F_TAB, sizeof tab);
  f_write(f, F_TAB, tab, sizeof tab);
  for (int id = F_U; id <= F_PC; id++) f_buf(f, id, (size_t)n * 8);
  f_buf(f, F_MUT, (size_t)n * 4);
  f_buf(f, F_MD, (size_t)E * 8);
  f_buf(f, F_SH, (size_t)E * 4);
  for (int id = F_BU; id <= F_BW; id++) f_buf(f, id, (size_t)nb * 16);
  for (int id = F_BPR; id <= F_BF2; id++) f_buf(f, id, (size_t)nb * 8);
  for (int id = F_GU; id <= F_SRC; id++) f_buf(f, id, (size_t)n * 16);
  f_buf(f, F_BQ, (size_t)nb * 16);
  f_buf(f, F_CON, sizeof f->C);
  f_buf(f, F_RES, R_COUNT * 16);
  f_buf(f, F_WALL, (size_t)nb * 32);
  f_buf(f, F_SUMS, CHECKS * 4);
  f_buf(f, F_HOLD, 16);
  f_buf(f, F_PART, ((size_t)n / 1 + 64) / 16 * 16 + GROUPS * 32); /* one sum for every 16 rows is more than any device will need */
  if (f->vary) {
    f_buf(f, F_T, (size_t)n * 8);
    f_buf(f, F_GT, (size_t)n * 16);
    f_buf(f, F_RM, (size_t)n * 8);
    f_buf(f, F_RF, (size_t)E * 4);
    f_buf(f, F_BX, (size_t)nb * 16);
    f_buf(f, F_BTE, (size_t)nb * 8);
    f_buf(f, F_BH, (size_t)nb * 16);
    f_buf(f, F_BM, (size_t)nb * 8);
  }
  if (!f->err) f->err = f->r->err ? f->r->err : f->p->err;
  if (!f->err) { /* the sweeps for one and for three components share their vectors: the larger set first */
    f->p->closed = f->closed;
    if (!plan(f->r, P_V4)) f->err = f->r->err ? f->r->err : CL_BUILD_PROGRAM_FAILURE;
    else if (f->model && !plan(f->r, P_V1)) f->err = f->r->err ? f->r->err : CL_BUILD_PROGRAM_FAILURE;
  }
  if (!f->err) *err = 0;
tidy:
  free(link);
  free(at);
  free(inv);
  free(face);
  free(key);
  free(g);
  free(tp);
end:
  hier_free(&h);
  if (*err) {
    if (f->err) *err = f->err;
    flow_free(f);
    return NULL;
  }
  return f;
}
/* for tests: an array of cells in the caller's order. wide: numbers per cell, 0 for an extended field */
int flow_peek(Flow *f, int id, int wide, double *out) {
  const size_t bytes = (size_t)f->n * (wide ? 4 * (size_t)wide : 8);
  float *t = malloc(bytes);
  if (!t) return MR_MEMORY;
  const int e = id >= 0 && id < F_COUNT && f->m[id] && f->size[id] >= bytes ? clEnqueueReadBuffer(f->d->q, f->m[id], CL_TRUE, 0, bytes, t, 0, NULL, NULL) : MR_STUCK;
  if (!e)
    for (int i = 0; i < f->n; i++)
      for (int x = 0; x < (wide ? wide : 1); x++) {
        double v = t[wide * i + x];
        if (!wide) {
          if (f->d->fp64) memcpy(&v, t + 2 * i, 8);
          else v = (double)t[2 * i] + (double)t[2 * i + 1];
        }
        out[(size_t)(wide ? wide : 1) * (size_t)f->perm[i] + (size_t)x] = v;
      }
  free(t);
  return e;
}
/* extended numbers between host and card */
static void ext_put(const Dev *d, float *out, const double v) {
  if (d->fp64) memcpy(out, &v, 8);
  else {
    out[0] = (float)v;
    out[1] = (float)(v - (double)out[0]);
  }
}
static double ext_get(const Dev *d, const float *in) {
  double v;
  if (!d->fp64) return (double)in[0] + (double)in[1];
  memcpy(&v, in, 8);
  return v;
}
int flow_put(Flow *f, const double *C, const double *Q, const double *const *cell, const double *const *face, const double *const *bnd) {
  const int n = f->n, nb = f->nb, big = n > f->entries ? n : f->entries;
  float *t = malloc(((size_t)(big > nb ? big : nb) + 1) * 16);
  if (!t) return MR_MEMORY;
  if (f->err) {
    free(t);
    return f->err;
  }
  int again = !f->made;
  float now[44];
  for (int i = 0; i < 44; i++) now[i] = (float)C[i];
  f->unit = f->comp ? 1 : (double)now[0] / C[0];
  now[18] = (float)(1 / (double)now[0]); /* its inverse in two parts (the speed in C[18] goes to F_RES) */
  now[19] = (float)(1 / (double)now[0] - (double)now[18]);
  if (now[12] >= 0) { /* the cell that keeps its pressure, in our order */
    for (int i = 0; i < n; i++)
      if (f->perm[i] == (int)C[12]) now[12] = (float)i;
  }
  if (memcmp(now, f->C, sizeof now)) again = 1;
  memcpy(f->C, now, sizeof now);
  f->have = now[14] > 0;
  f_write(f, F_CON, f->C, sizeof f->C);
  for (int b = 0; b < nb; b++)
    for (int x = 0; x < 4; x++) t[4 * b + x] = (float)Q[(size_t)x * (size_t)nb + (size_t)f->bf[b]];
  f_write(f, F_BQ, t, (size_t)nb * 16);
  static const int id[6] = {F_U, F_V, F_W, F_P, F_K, F_E};
  for (int q = 0; q < 6; q++) {
    for (int i = 0; i < n; i++) ext_put(f->d, t + 2 * i, cell[q][f->perm[i]]);
    f_write(f, id[q], t, (size_t)n * 8);
  }
  for (int i = 0; i < n; i++) t[i] = (float)cell[6][f->perm[i]];
  f_write(f, F_MUT, t, (size_t)n * 4);
  memset(t, 0, (size_t)f->entries * 8);
  for (int k = 0; k < f->nInt; k++) ext_put(f->d, t + 2 * f->fpos[k], face[0][k] * f->unit);
  f_write(f, F_MD, t, (size_t)f->entries * 8);
  memset(t, 0, (size_t)f->entries * 4);
  for (int k = 0; k < f->nInt; k++) t[f->fpos[k]] = (float)face[1][k];
  f_write(f, F_SH, t, (size_t)f->entries * 4);
  for (int b = 0; b < nb; b++) {
    const int c = f->bf[b];
    for (int x = 0; x < 3; x++) t[4 * b + x] = (float)bnd[x][c];
    t[4 * b + 3] = (float)(face[0][f->nInt + c] * f->unit);
  }
  f_write(f, F_BU, t, (size_t)nb * 16);
  for (int b = 0; b < nb; b++) {
    const int c = f->bf[b];
    t[4 * b] = (float)bnd[4][c];
    t[4 * b + 1] = (float)bnd[5][c];
    t[4 * b + 2] = (float)face[1][f->nInt + c];
    t[4 * b + 3] = (float)bnd[9][c];
  }
  f_write(f, F_BT, t, (size_t)nb * 16);
  for (int b = 0; b < nb; b++) {
    const int c = f->bf[b];
    for (int x = 0; x < 3; x++) t[4 * b + x] = (float)bnd[6 + x][c];
    t[4 * b + 3] = 0;
  }
  f_write(f, F_BW, t, (size_t)nb * 16);
  for (int b = 0; b < nb; b++) ext_put(f->d, t + 2 * b, bnd[3][f->bf[b]]);
  f_write(f, F_BPR, t, (size_t)nb * 8);
  if (!f->err) { /* gradient left from the last iteration: the first boundary values use it */
    memset(t, 0, (size_t)n * 16);
    if (cell[7])
      for (int i = 0; i < n; i++)
        for (int x = 0; x < 3; x++) t[4 * i + x] = (float)cell[7][3 * (size_t)f->perm[i] + (size_t)x];
    f_write(f, F_GP, t, (size_t)n * 16);
    const float first[4 * R_COUNT] = {(float)C[18]}; /* speed of the last iteration: backflow at the outlets uses it before the new one is known */
    f_write(f, F_RES, first, sizeof first);
  }
  free(t);
  if (again && f->made) {
    List *l[] = {&f->lead, &f->bc, &f->bc0, &f->flux, &f->even, &f->after, &f->turb1, &f->turb2, &f->turb3, &f->walls, &f->heat1, &f->heat2};
    for (size_t i = 0; i < sizeof l / sizeof *l; i++) list_clear(l[i]);
    for (int i = 0; i < 2; i++) {
      if (f->add_u[i]) clReleaseKernel(f->add_u[i]);
      if (f->add_e[i]) clReleaseKernel(f->add_e[i]);
      if (f->add_k[i]) clReleaseKernel(f->add_k[i]);
      f->add_u[i] = f->add_e[i] = f->add_k[i] = NULL;
    }
    f->take = f->add_t = NULL;
    f->made = 0;
  }
  return f->err;
}
static void put_pair(Flow *f, int id, float *t, int n, const int *order, const double *a, const double *b) {
  for (int i = 0; i < n; i++) {
    t[2 * i] = (float)a[order[i]];
    t[2 * i + 1] = (float)b[order[i]];
  }
  f_write(f, id, t, (size_t)n * 8);
}
int flow_heat_put(Flow *f, const double *X, const double *const *cell, const double *const *bnd, const double *G) {
  const int n = f->n, nb = f->nb;
  if (!f->vary) return MR_STUCK;
  float *t = malloc(((size_t)(n > nb ? n : nb) + 1) * 16);
  if (!t) return MR_MEMORY;
  for (int i = 0; i < n; i++) ext_put(f->d, t + 2 * i, cell[0][f->perm[i]]);
  f_write(f, F_T, t, (size_t)n * 8);
  put_pair(f, F_RM, t, n, f->perm, cell[1], cell[2]);
  memset(t, 0, (size_t)n * 16); /* volume over the momentum diagonal of the last iteration: the far field uses it before the next one is known */
  for (int i = 0; i < n; i++) t[4 * i] = (float)cell[3][f->perm[i]];
  f_write(f, F_D4, t, (size_t)n * 16);
  memset(t, 0, (size_t)n * 16);
  if (G)
    for (int i = 0; i < n; i++)
      for (int x = 0; x < 3; x++) t[4 * i + x] = (float)G[3 * (size_t)f->perm[i] + (size_t)x];
  f_write(f, F_GT, t, (size_t)n * 16);
  for (int w = 0; w < 2; w++) { /* what is given at the face; velocity given and kind */
    for (int b = 0; b < nb; b++)
      for (int x = 0; x < 4; x++) t[4 * b + x] = w && x == 3 ? (float)f->kind[b] : (float)X[(size_t)(4 * w + x) * (size_t)nb + (size_t)f->bf[b]];
    f_write(f, w ? F_BK : F_BX, t, (size_t)nb * 16);
  }
  for (int b = 0; b < nb; b++) ext_put(f->d, t + 2 * b, bnd[0][f->bf[b]]);
  f_write(f, F_BTE, t, (size_t)nb * 8);
  put_pair(f, F_BM, t, nb, f->bf, bnd[1], bnd[2]);
  for (int b = 0; b < nb; b++) {
    for (int x = 0; x < 3; x++) t[4 * b + x] = (float)bnd[3 + x][f->bf[b]];
    t[4 * b + 3] = 0;
  }
  f_write(f, F_BH, t, (size_t)nb * 16);
  free(t);
  return f->err;
}
int flow_heat_get(Flow *f, double *const *cell, double *const *bnd, double *G, double *rf) {
  const int n = f->n, nb = f->nb, big = n > f->entries ? n : f->entries;
  if (!f->vary) return MR_STUCK;
  float *t = malloc(((size_t)(big > nb ? big : nb) + 1) * 16);
  if (!t) return MR_MEMORY;
  int e = f_read(f, F_T, (size_t)n * 8, t);
  for (int i = 0; i < n && !e; i++) cell[0][f->perm[i]] = ext_get(f->d, t + 2 * i);
  if (!e) e = f_read(f, F_RM, (size_t)n * 8, t);
  for (int i = 0; i < n && !e; i++) {
    if (f->comp) cell[1][f->perm[i]] = t[2 * i];
    if (f->C[30] > 0) cell[2][f->perm[i]] = t[2 * i + 1];
  }
  if (!e && f->comp) e = f_read(f, F_D4, (size_t)n * 16, t);
  for (int i = 0; i < n && !e && f->comp; i++) cell[3][f->perm[i]] = t[4 * i];
  if (!e && G) e = f_read(f, F_GT, (size_t)n * 16, t);
  if (G)
    for (int i = 0; i < n && !e; i++)
      for (int x = 0; x < 3; x++) G[3 * (size_t)f->perm[i] + (size_t)x] = t[4 * i + x];
  if (!e) e = f_read(f, F_BTE, (size_t)nb * 8, t);
  for (int b = 0; b < nb && !e; b++) bnd[0][f->bf[b]] = ext_get(f->d, t + 2 * b);
  if (!e) e = f_read(f, F_BM, (size_t)nb * 8, t);
  for (int b = 0; b < nb && !e; b++) {
    if (f->comp) bnd[1][f->bf[b]] = t[2 * b];
    if (f->C[30] > 0) bnd[2][f->bf[b]] = t[2 * b + 1];
  }
  if (!e) e = f_read(f, F_BH, (size_t)nb * 16, t);
  for (int b = 0; b < nb && !e; b++) {
    bnd[3][f->bf[b]] = t[4 * b];
    bnd[4][f->bf[b]] = t[4 * b + 1];
    bnd[5][f->bf[b]] = t[4 * b + 2];
  }
  if (!e) e = f_read(f, F_RF, (size_t)f->entries * 4, t);
  for (int k = 0; k < f->nInt && !e; k++) rf[k] = f->comp ? (double)t[f->fpos[k]] : (double)t[f->fpos[k]] / f->unit;
  free(t);
  return e;
}
double flow_bytes(const Flow *f) {
  double b = (double)sys_bytes(f->r) + (double)sys_bytes(f->p);
  for (int i = 0; i < F_COUNT; i++) b += (double)f->size[i];
  return b;
}
/* what forces on the boundaries need, face by face: pressure there, velocity in the cell, then velocity and viscosity of the face */
int flow_walls(Flow *f, double *const *out) {
  const int nb = f->nb;
  if (f->err) return f->err;
  if (!f->made) f_plan(f);
  f_run(f, &f->walls);
  float *t = malloc(((size_t)nb + 1) * 32);
  if (!t) return MR_MEMORY;
  static const int id[3] = {F_WALL, F_BU, F_BW};
  for (int q = 0; q < 3 && !f->err; q++) {
    f->err = f_read(f, id[q], (size_t)nb * (q ? 16 : 32), t);
    for (int b = 0; b < nb && !f->err; b++) {
      const int c = f->bf[b];
      if (q == 0)
        for (int x = 0; x < 4; x++) out[x][c] = ext_get(f->d, t + 8 * b + 2 * x);
      else if (q == 1)
        for (int x = 0; x < 3; x++) out[4 + x][c] = t[4 * b + x];
      else out[7][c] = t[4 * b];
    }
  }
  free(t);
  return f->err;
}
int flow_get(Flow *f, double *const *cell, double *const *face, double *const *bnd, double *const *grad) {
  const int n = f->n, nb = f->nb, big = n > f->entries ? n : f->entries;
  float *t = malloc(((size_t)(big > nb ? big : nb) + 1) * 16);
  if (!t) return MR_MEMORY;
  int e = 0;
#define TAKE(id, bytes) (e = e ? e : f_read(f, id, bytes, t))
  static const int id[6] = {F_U, F_V, F_W, F_P, F_K, F_E};
  for (int q = 0; q < 6; q++)
    if (!TAKE(id[q], (size_t)n * 8))
      for (int i = 0; i < n; i++) cell[q][f->perm[i]] = ext_get(f->d, t + 2 * i);
  if (!TAKE(F_MUT, (size_t)n * 4))
    for (int i = 0; i < n; i++) cell[6][f->perm[i]] = t[i];
  if (!TAKE(F_MD, (size_t)f->entries * 8))
    for (int k = 0; k < f->nInt; k++) face[0][k] = ext_get(f->d, t + 2 * f->fpos[k]) / f->unit;
  if (!TAKE(F_SH, (size_t)f->entries * 4))
    for (int k = 0; k < f->nInt; k++) face[1][k] = t[f->fpos[k]];
  if (!TAKE(F_BU, (size_t)nb * 16))
    for (int b = 0; b < nb; b++) {
      const int c = f->bf[b];
      for (int x = 0; x < 3; x++) bnd[x][c] = t[4 * b + x];
      face[0][f->nInt + c] = (double)t[4 * b + 3] / f->unit;
    }
  if (!TAKE(F_BT, (size_t)nb * 16))
    for (int b = 0; b < nb; b++) {
      const int c = f->bf[b];
      bnd[4][c] = t[4 * b];
      bnd[5][c] = t[4 * b + 1];
      face[1][f->nInt + c] = t[4 * b + 2];
      bnd[9][c] = t[4 * b + 3];
    }
  if (!TAKE(F_BW, (size_t)nb * 16))
    for (int b = 0; b < nb; b++)
      for (int x = 0; x < 3; x++) bnd[6 + x][f->bf[b]] = t[4 * b + x];
  if (!TAKE(F_BPR, (size_t)nb * 8))
    for (int b = 0; b < nb; b++) bnd[3][f->bf[b]] = ext_get(f->d, t + 2 * b);
  static const int gid[4] = {F_GU, F_GV, F_GW, F_GP};
  for (int q = 0; q < 4; q++)
    if (grad[q] && !TAKE(gid[q], (size_t)n * 16))
      for (int i = 0; i < n; i++)
        for (int x = 0; x < 3; x++) grad[q][3 * (size_t)f->perm[i] + (size_t)x] = t[4 * i + x];
  free(t);
  return e;
}
