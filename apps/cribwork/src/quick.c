/* Cribwork Quick solver core: solids as signed distance fields, solved directly on a regular grid of cells.
   No library, no libc. Built to WASM with SIMD by src/build.sh, driven by js/quick.js.

   Method in short
   - Geometry: a list of primitives combined in order (add, cut, keep-common, hollow) into one signed distance field.
   - Surface: dual contouring on its own grid. Every quad surrounds one crossing whose primitive and face are known, so faces can be picked.
   - Solver: trilinear bricks with nine internal bending modes condensed out. Full cells share one matrix. That matrix splits into tiny blocks
     when written in products of (1, x, y, z), which makes the matrix-free product about as cheap as reading the memory.
     Cells crossed by the surface are weighted per octant (finite cell method) and get their own 24x24 matrix.
     Supports act through surface integrals, so they need not line up with the grid.
   - Conjugate gradients with one geometric multigrid V-cycle as preconditioner; coarse grids re-derive their octant weights from the finer cells.
   - Stress: linear fit through the cell stresses around a surface point, evaluated at the point, then made to agree with the surface load there.

   Inside this file lengths are in units of the finest cell (hx = 1) unless a name says "world", and E = 1.

   The desktop app compiles the same file as C++ inside desktop/native/src/quick_impl.h (CW_NATIVE defined). That file supplies the memory,
   the thread pool and wider vectors behind the macros below, and its own products, transfers and sums; in the browser the macros mean the plain loop. */
#ifndef CW_NATIVE
#include <wasm_simd128.h>
typedef float f32; typedef double f64; typedef int i32; typedef unsigned char u8; typedef unsigned int u32; typedef unsigned long long u64;
#define API(name) __attribute__((export_name(#name))) name
#define INL static inline __attribute__((always_inline))
#define NOINL static __attribute__((noinline))
#define ADDR(T, v) ((T)(unsigned long)(v))
#define HANDLE(p) (u32)(unsigned long)(p)
#define LOOP(i, n) for (i32 i = 0; i < n; i++)             /* turns do not depend on each other */
#define LOOP_END
#define PIECES(i, a, n, step) for (i32 i = a; i < n; i += step)
#define PIECES_END
#define OWN_LIST                                           /* a primitive list of this piece alone */
#define POINTS(i, n) for (i32 i = 0; i < n; i++)
#define POINTS_END
#define LAYERS(k, n) for (i32 k = 0; k < n; k++)             /* a layer of cells adds to the nodes below and above it */
#define LAYERS_END
#define NEAR_CELL nb++
#define OWN_CUTS(k)
#define PUT_CUT(q, f) pushCut(q, f)
#define CELL_FIT(sl, cc) if (sl < 0) { if (csN == csCap) { alloc(96 * 256 - 48); csCap += 256; } sl = csSlot[cc] = csN++; cellStress(L, x, cc, cs + 24 * sl); }
#define FIND(x) ({ int q_ = (x); while (par[q_] != q_) q_ = par[q_]; q_; })
#define KH(c, p, e, r) ({ f64 s_ = 0; for (int a_ = 0; a_ < 8; a_++) for (int b_ = 0; b_ < 8; b_++) s_ += HAD(p, a_) * K[(c) * 8 + a_][(e) * 8 + b_] * HAD(r, b_); s_ / 64; })
#define CU(v) ({ f64 v_ = (v); v_ > 0 ? v_ * v_ * v_ : 0; })
#define FLAT(a) a[0]                                       /* a square array read as one row */
#define QW 4
#endif
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define BIG 1e30f
INL f32 sqf(f32 x) { return __builtin_sqrtf(x); }
INL f64 sqd(f64 x) { return __builtin_sqrt(x); }
INL f32 absf(f32 x) { return __builtin_fabsf(x); }
INL f64 absd(f64 x) { return __builtin_fabs(x); }
INL i32 floori(f32 x) { return (i32)__builtin_floorf(x); }
INL f32 clampf(f32 x, f32 a, f32 b) { return x < a ? a : x > b ? b : x; }
#ifndef CW_NATIVE
void *memset(void *d, int c, unsigned long n) { u8 *p = d; while (n--) *p++ = (u8)c; return d; }
void *memcpy(void *d, const void *s, unsigned long n) { u8 *p = d; const u8 *q = s; while (n--) *p++ = *q++; return d; }

/* ---------- memory: one stack that JS marks and rewinds ---------- */
extern u8 __heap_base;
static u32 top = 0, oom = 0;
static void *alloc(u64 n) {
  if (!top) top = ((u32)(unsigned long)&__heap_base + 15) & ~15u;
  n = (n + 63) & ~15ull;
  u64 want = (u64)top + n;
  u64 have = (u64)__builtin_wasm_memory_size(0) << 16;
  if (want > have) {
    u64 pages = (want - have + 65535) >> 16;
    if (want > 4000000000ull || __builtin_wasm_memory_grow(0, pages + 16) == (unsigned long)-1) { oom = 1; __builtin_trap(); }
  }
  void *p = (void *)(unsigned long)top;
  top = (u32)want;
  return p;
}
static void *zalloc(u64 n) { void *p = alloc(n); __builtin_memset(p, 0, n); return p; }
#endif
u32 API(q_alloc)(u32 n) { return HANDLE((void *)alloc(n)); }
u32 API(q_mark)(void) { if (!top) alloc(0); return top; }
void API(q_rewind)(u32 m) { top = m; }
i32 API(q_oom)(void) { return oom; }

/* ================================================================ signed distance field ================================================================ */
enum { P_BOX, P_CONE, P_SPHERE, P_POLY, P_MESH, P_GRID, P_SHELL, P_SLOT };
enum { O_ADD, O_CUT, O_AND };
typedef struct { /* 36 words, written by JS */
  i32 type, op, data, n;
  f32 blend, round, scale, open; /* open: shell opening, 0 none, 1..6 = -x +x -y +y -z +z in the shell's own axes */
  f32 M[12];                     /* world (grid axes) -> local, row major 3x4 */
  f32 p[8];
  i32 data2, data3, last, flags;
  f32 pad[4];
} Prim;
static Prim *prims; static i32 nprims; static f32 lipschitz = 1; static f32 shellReach = 0; static int blends = 0; static f32 blendMax = 0;
void API(q_prims)(Prim *p, i32 n) {
  prims = p; nprims = n; lipschitz = 1; shellReach = 0; blends = 0; blendMax = 0;
  for (i32 i = 0; i < n; i++) { if (p[i].blend > 0) { blends = 1; lipschitz = 1.05f; blendMax = MAX(blendMax, p[i].blend); } if (p[i].type == P_SHELL) shellReach += p[i].p[0] * 2.6f; }
}

/* exact distance to a polygon in its plane, negative inside; g = in-plane gradient, *side = nearest side */
INL f32 polyDist(const f32 *v, i32 n, f32 x, f32 y, f32 *gx, f32 *gy, i32 *side, int full) {
  f32 best = BIG, bx = 0, by = 0; i32 bs = 0; int in = 0;
  for (i32 i = 0, j = n - 1; i < n; j = i++) {
    f32 ax = v[2 * j], ay = v[2 * j + 1], ex = v[2 * i] - ax, ey = v[2 * i + 1] - ay, wx = x - ax, wy = y - ay;
    f32 t = clampf((wx * ex + wy * ey) / (ex * ex + ey * ey + 1e-30f), 0, 1), dx = wx - t * ex, dy = wy - t * ey, d = dx * dx + dy * dy;
    /* at a corner two sides tie: take the one the point faces more squarely */
    if (d < best * 0.99999f) { best = d; bx = dx; by = dy; bs = j; }
    else if (full && d <= best * 1.00001f + 1e-24f) { f32 l0 = sqf(ex * ex + ey * ey), c0 = absf(wx * ey - wy * ex) / l0; f32 px = v[2 * bs], py = v[2 * bs + 1]; i32 q = (bs + 1) % n; f32 fx = v[2 * q] - px, fy = v[2 * q + 1] - py, l1 = sqf(fx * fx + fy * fy), c1 = absf((x - px) * fy - (y - py) * fx) / l1; if (c0 > c1) { bs = j; bx = dx; by = dy; best = d; } }
    if ((v[2 * i + 1] > y) != (v[2 * j + 1] > y) && x < (v[2 * j] - v[2 * i]) * (y - v[2 * i + 1]) / (v[2 * j + 1] - v[2 * i + 1]) + v[2 * i]) in = !in;
  }
  f32 l = sqf(best);
  if (full) {
    *side = bs;
    f32 fx, fy, tt; { i32 q = (bs + 1) % n; fx = v[2 * q] - v[2 * bs]; fy = v[2 * q + 1] - v[2 * bs + 1]; tt = ((x - v[2 * bs]) * fx + (y - v[2 * bs + 1]) * fy) / (fx * fx + fy * fy + 1e-30f); }
    if ((tt <= 0 || tt >= 1) && l > 1e-6f * (absf(x) + absf(y)) + 1e-9f) { f32 s = (in ? -1.f : 1.f) / l; *gx = bx * s; *gy = by * s; }
    else { i32 q = (bs + 1) % n; f32 ex = v[2 * q] - v[2 * bs], ey = v[2 * q + 1] - v[2 * bs + 1], m = 1 / sqf(ex * ex + ey * ey + 1e-30f); *gx = ey * m; *gy = -ex * m; }
  }
  return in ? -l : l;
}

/* closest point on a triangle soup with a bounding volume tree and stored normals of corners, edges and faces for the sign.
   data -> nodes {f32 lo[3]; i32 a; f32 hi[3]; i32 b}  leaf: b < 0, triangles a .. a - b - 1 ; inner: children a, b
   data2 -> per triangle 9 floats corners, 21 floats normals: face, corner 0..2, edge 01 12 20
   data3 -> per triangle face id */
typedef struct { f32 lo[3]; i32 a; f32 hi[3]; i32 b; } Bvh;
INL f32 triDist2(const f32 *t, const f32 *p, f32 *q, i32 *feat) {
  f32 ab[3], ac[3], ap[3];
  for (int i = 0; i < 3; i++) { ab[i] = t[3 + i] - t[i]; ac[i] = t[6 + i] - t[i]; ap[i] = p[i] - t[i]; }
#define DOT(a, b) ((a)[0] * (b)[0] + (a)[1] * (b)[1] + (a)[2] * (b)[2])
  f32 d1 = DOT(ab, ap), d2 = DOT(ac, ap), u = 0, v = 0; i32 f;
  f32 bb = DOT(ab, ab), cc = DOT(ac, ac), bc = DOT(ab, ac);
  f32 d3 = d1 - bb, d4 = d2 - bc, d5 = d1 - bc, d6 = d2 - cc;
  f32 vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
  if (d1 <= 0 && d2 <= 0) f = 1;
  else if (d3 >= 0 && d4 <= d3) { u = 1; f = 2; }
  else if (d6 >= 0 && d5 <= d6) { v = 1; f = 3; }
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) { u = d1 / (d1 - d3); f = 4; }
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) { v = d2 / (d2 - d6); f = 6; }
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { v = (d4 - d3) / ((d4 - d3) + (d5 - d6)); u = 1 - v; f = 5; }
  else { f32 m = 1 / (va + vb + vc); u = vb * m; v = vc * m; f = 0; }
  f32 s = 0;
  for (int i = 0; i < 3; i++) { q[i] = t[i] + u * ab[i] + v * ac[i]; f32 e = p[i] - q[i]; s += e * e; }
  *feat = f;
  return s;
}
INL f32 boxD2(const Bvh *b, const f32 *p) { f32 s = 0; for (int i = 0; i < 3; i++) { f32 e = p[i] < b->lo[i] ? b->lo[i] - p[i] : p[i] > b->hi[i] ? p[i] - b->hi[i] : 0; s += e * e; } return s; }
NOINL f32 meshDist(Prim *P, const f32 *p, f32 *g, i32 *face) {
  const Bvh *N = ADDR(const Bvh *, P->data); const f32 *T = ADDR(const f32 *, P->data2); const i32 *F = ADDR(const i32 *, P->data3);
  f32 q[3], bq[3]; i32 ft, bf, bt = P->last; /* start from the triangle hit last time: neighbours in space are usually neighbours in the query order */
  f32 best = triDist2(T + 30 * bt, p, bq, &bf);
  i32 st[64], sp = 0; st[sp++] = 0;
  while (sp) {
    const Bvh *b = N + st[--sp];
    if (boxD2(b, p) >= best) continue;
    if (b->b < 0) { for (i32 t = b->a; t < b->a - b->b; t++) { f32 d = triDist2(T + 30 * t, p, q, &ft); if (d < best) { best = d; bt = t; bf = ft; bq[0] = q[0]; bq[1] = q[1]; bq[2] = q[2]; } } }
    else { f32 da = boxD2(N + b->a, p), db = boxD2(N + b->b, p); if (sp > 60) continue; if (da < db) { if (db < best) st[sp++] = b->b; if (da < best) st[sp++] = b->a; } else { if (da < best) st[sp++] = b->a; if (db < best) st[sp++] = b->b; } }
  }
  P->last = bt;
  const f32 *nm = T + 30 * bt + 9 + 3 * bf, *fn = T + 30 * bt + 9;
  f32 e[3] = { p[0] - bq[0], p[1] - bq[1], p[2] - bq[2] }, s = DOT(e, nm), l = sqf(best);
  if (g) {
    *face = F[bt];
    if (l > 1e-7f * P->scale && bf) { f32 m = (s < 0 ? -1.f : 1.f) / l; g[0] = e[0] * m; g[1] = e[1] * m; g[2] = e[2] * m; }
    else { g[0] = fn[0]; g[1] = fn[1]; g[2] = fn[2]; }
  }
  return s < 0 ? -l : l;
}
/* a sampled field (material layout from "Lighten"): p = origin, spacing, dims in n, data2, data3 */
INL f32 gridAt(const f32 *v, i32 nx, i32 ny, i32 nz, f32 x, f32 y, f32 z, f32 *g) {
  x = clampf(x, 0, nx - 1.001f); y = clampf(y, 0, ny - 1.001f); z = clampf(z, 0, nz - 1.001f);
  i32 i = (i32)x, j = (i32)y, k = (i32)z; f32 a = x - i, b = y - j, c = z - k;
  const f32 *q = v + i + nx * (j + ny * k); i32 X = 1, Y = nx, Z = nx * ny;
  f32 v00 = q[0] + a * (q[X] - q[0]), v10 = q[Y] + a * (q[Y + X] - q[Y]), v01 = q[Z] + a * (q[Z + X] - q[Z]), v11 = q[Z + Y] + a * (q[Z + Y + X] - q[Z + Y]);
  if (g) {
    f32 d00 = q[X] - q[0], d10 = q[Y + X] - q[Y], d01 = q[Z + X] - q[Z], d11 = q[Z + Y + X] - q[Z + Y];
    g[0] = (1 - c) * ((1 - b) * d00 + b * d10) + c * ((1 - b) * d01 + b * d11); g[1] = (1 - c) * (v10 - v00) + c * (v11 - v01); g[2] = (1 - b) * (v01 - v00) + b * (v11 - v10);
  }
  return (1 - c) * (v00 + b * (v10 - v00)) + c * (v01 + b * (v11 - v01));
}

/* distance of one primitive; full also gives the unit gradient (in world/grid axes) and local face number */
INL f32 primDist(Prim *P, const f32 *w, f32 *G, i32 *face, int full) {
  const f32 *M = P->M; f32 q[3], g[3] = { 0, 0, 0 }; i32 fc = 0; f32 d;
  for (int i = 0; i < 3; i++) q[i] = M[4 * i] * w[0] + M[4 * i + 1] * w[1] + M[4 * i + 2] * w[2] + M[4 * i + 3];
  switch (P->type) {
  case P_BOX: { /* p = half sizes less rounding */
    f32 e[3]; for (int i = 0; i < 3; i++) e[i] = absf(q[i]) - P->p[i];
    f32 m = MAX(e[0], MAX(e[1], e[2]));
    if (m <= 0) d = m; else { f32 a = MAX(e[0], 0), b = MAX(e[1], 0), c = MAX(e[2], 0); d = sqf(a * a + b * b + c * c); }
    if (full) {
      int k = e[0] >= e[1] ? (e[0] >= e[2] ? 0 : 2) : (e[1] >= e[2] ? 1 : 2);
      fc = 2 * k + (q[k] > 0);
      if (m <= 0 || d < 1e-12f) g[k] = q[k] > 0 ? 1 : -1; else for (int i = 0; i < 3; i++) g[i] = e[i] > 0 ? (q[i] > 0 ? e[i] : -e[i]) / d : 0;
    }
    d -= P->round; break; }
  case P_CONE: { /* p: bottom radius, top radius, half height (all less rounding), bore radius ; faces 0 bottom 1 top 2 side 3 bore */
    f32 r1 = P->p[0], r2 = P->p[1], h = P->p[2], ri = P->p[3], rho = sqf(q[0] * q[0] + q[1] * q[1]);
    f32 sl = 1 / sqf(4 * h * h + (r1 - r2) * (r1 - r2) + 1e-30f), nr = 2 * h * sl, nz = (r1 - r2) * sl;
    f32 ds = (rho - r1) * nr + (q[2] + h) * nz, dt = absf(q[2]) - h, gr = 0, gz = 0;
    if (ds <= 0 && dt <= 0) { if (ds > dt) { d = ds; gr = nr; gz = nz; fc = 2; } else { d = dt; gz = q[2] > 0 ? 1 : -1; fc = q[2] > 0; } }
    else {
      f32 zc = q[2] > 0 ? h : -h, rc = q[2] > 0 ? r2 : r1; /* nearest cap */
      f32 cr = MIN(rho, rc), a = rho - cr, b = q[2] - zc, dc = a * a + b * b;
      f32 t = clampf(((rho - r1) * (r2 - r1) + (q[2] + h) * 2 * h) * sl * sl, 0, 1), sr = r1 + t * (r2 - r1), sz = -h + 2 * h * t, a2 = rho - sr, b2 = q[2] - sz, dd = a2 * a2 + b2 * b2;
      if (dd < dc) { d = sqf(dd); gr = a2; gz = b2; fc = 2; } else { d = sqf(dc); gr = a; gz = b; fc = q[2] > 0; }
      if (full) { if (absf(dd - dc) <= 1e-5f * (dd + dc) + 1e-24f) { if (ds > dt) fc = 2; else fc = q[2] > 0; } if (fc == 2 && t > 0 && t < 1) { gr = nr; gz = nz; } /* square to the wall, exact even when the point is on it */ else if (fc < 2 && rho < rc) { gr = 0; gz = q[2] > 0 ? 1 : -1; } else if (d > 1e-7f * (h + r1 + r2)) { gr /= d; gz /= d; } else if (ds > dt) { gr = nr; gz = nz; fc = 2; } else { gr = 0; gz = q[2] > 0 ? 1 : -1; fc = q[2] > 0; } }
    }
    d -= P->round;
    if (ri > 0) { f32 b = ri - rho; if (b > d) { d = b; gr = -1; gz = 0; fc = 3; } }
    if (full) { f32 m = rho > 1e-12f ? 1 / rho : 0; g[0] = gr * q[0] * m; g[1] = gr * q[1] * m; g[2] = gz; }
    break; }
  case P_SPHERE: { f32 r = sqf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2]); d = r - P->p[0]; f32 s = 1; if (P->p[1] > 0 && P->p[1] - r > d) { d = P->p[1] - r; s = -1; fc = 1; } if (full && r > 0) { s /= r; g[0] = q[0] * s; g[1] = q[1] * s; g[2] = q[2] * s; } break; }
  case P_SLOT: case P_POLY: { /* p[0] half height less rounding ; faces 0 bottom 1 top 2+i side i */
    f32 gx = 0, gy = 0; i32 sd = 0, r = 0; f32 a;
    if (P->type == P_POLY) a = polyDist(ADDR(const f32 *, P->data), P->n, q[0], q[1], &gx, &gy, &sd, full);
    else { f32 X = q[0] - clampf(q[0], -P->p[1], P->p[1]), l = sqf(X * X + q[1] * q[1]); a = l - P->p[2]; if (full && l > 0) { gx = X / l; gy = q[1] / l; } sd = 0; }
    (void)r;
    a += P->round; f32 b = absf(q[2]) - P->p[0], s = q[2] > 0 ? 1 : -1;
    if (a <= 0 || b <= 0) { if (a > b) { d = a; g[0] = gx; g[1] = gy; fc = 2 + sd; } else { d = b; g[2] = s; fc = q[2] > 0; } }
    else { d = sqf(a * a + b * b); g[0] = gx * a / d; g[1] = gy * a / d; g[2] = s * b / d; fc = a > b ? 2 + sd : q[2] > 0; }
    d -= P->round; break; }
  case P_MESH: { f32 s = P->scale; f32 u[3] = { q[0] / s, q[1] / s, q[2] / s }; d = meshDist(P, u, full ? g : 0, &fc) * s; break; }
  case P_GRID: { f32 m = 1 / P->p[3]; f32 cut = P->p[4]; d = gridAt(ADDR(const f32 *, P->data), P->n, P->data2, P->data3, (q[0] - P->p[0]) * m, (q[1] - P->p[1]) * m, (q[2] - P->p[2]) * m, full ? g : 0) - cut; d *= P->scale; if (full) { f32 l = sqf(DOT(g, g)); l = l > 0 ? 1 / l : 0; g[0] *= l; g[1] *= l; g[2] *= l; } break; }
  default: d = BIG;
  }
  if (full) { *face = fc; for (int i = 0; i < 3; i++) G[i] = M[i] * g[0] + M[4 + i] * g[1] + M[8 + i] * g[2]; }
  return d;
}

/* fillet between two blocks: the space between a face of A and a face of B, less a round of radius r, kept within the other sides of both */
enum { FILLET = 0x4000 };
NOINL f32 strip(Prim *A, Prim *B, const f32 *w, f32 r, f32 *n, i32 *id, i32 ka, i32 kb) {
  f32 e[2][3], ax[2][3][3], best = BIG; Prim *P[2] = { A, B };
  for (int b = 0; b < 2; b++) for (int i = 0; i < 3; i++) { const f32 *M = P[b]->M + 4 * i; f32 q = M[0] * w[0] + M[1] * w[1] + M[2] * w[2] + M[3], s = q > 0 ? 1 : -1; e[b][i] = s * q - P[b]->p[i] - P[b]->round; for (int c = 0; c < 3; c++) ax[b][i][c] = s * M[c]; }
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) {
    f32 c = DOT(ax[0][i], ax[1][j]); if (c > .98f || c < -.98f) continue;
    f32 a = e[0][i], b = e[1][j]; if (a > r || b > r || a < -.5f * r || b < -.5f * r) continue;
    f32 u = r - a, v = r - b, l = sqf((u * u + v * v - 2 * u * v * c) / (1 - c * c)), d = r - l, q = 1 / ((1 - c * c) * l + 1e-30f), x = (u - c * v) * q, y = (v - c * u) * q; f32 g[3]; for (int k = 0; k < 3; k++) g[k] = x * ax[0][i][k] + y * ax[1][j][k];
    i32 f = kb << 16 | FILLET;
    for (int m = 0; m < 2; m++) for (int k = 0; k < 3; k++) if (k != (m ? j : i) && e[m][k] > d) { d = e[m][k]; g[0] = ax[m][k][0]; g[1] = ax[m][k][1]; g[2] = ax[m][k][2]; f = (m ? kb : ka) << 16 | (2 * k + (DOT(g, (P[m]->M + 4 * k)) > 0)); }
    if (d < best) { best = d; n[0] = g[0]; n[1] = g[1]; n[2] = g[2]; *id = f; }
  }
  return best;
}
/* the whole feature list at a point. id = primitive << 16 | face */
INL f32 csg(const i32 *list, i32 nl, const f32 *w, f32 *G, i32 *id, int full) {
  f32 D = BIG, g[3], gg[3] = { 0, 0, 1 }; i32 ii = -1, fc = 0;
  for (i32 l = 0; l < nl; l++) {
    i32 k = list[l]; Prim *P = prims + k;
    if (P->type == P_SHELL) {
      f32 t = P->p[0];
      if (D > BIG * .5f) continue;
      /* opening: the hollow is also swept out through one side (approximated by the same hollow moved outwards, good for walls that run along that direction) */
      f32 in = D + t;
      if (P->open > 0) {
        int a = ((int)P->open - 1) >> 1; f32 s = ((int)P->open - 1) & 1 ? 1.f : -1.f; f32 loc = P->M[4 * a] * w[0] + P->M[4 * a + 1] * w[1] + P->M[4 * a + 2] * w[2] + P->M[4 * a + 3];
        f32 lim = P->p[1]; /* face position along that axis */
        f32 beyond = s * (loc - lim) + 2.5f * t; /* > 0 near and past the open face: judge the hollow a little deeper instead */
        if (beyond > 0) { f32 w2[3]; for (int i = 0; i < 3; i++) w2[i] = w[i] - s * beyond * P->M[4 * a + i]; f32 D2 = BIG, g2[3]; i32 f2;
          for (i32 m = 0; m < l; m++) { Prim *Q = prims + list[m]; if (Q->type == P_SHELL) continue; f32 e = primDist(Q, w2, g2, &f2, 0); if (Q->op == O_ADD) D2 = MIN(D2, e); else if (Q->op == O_CUT) D2 = MAX(D2, -e); else D2 = MAX(D2, e); }
          in = D2 + t;
          if (full && -in > D) { /* wall next to the opening: gradient by differences */
            f32 e = .02f * t; for (int i = 0; i < 3; i++) { f32 v[2]; for (int sg = 0; sg < 2; sg++) { f32 w3[3] = { w2[0], w2[1], w2[2] }; w3[i] += sg ? e : -e; f32 D3 = BIG; for (i32 m = 0; m < l; m++) { Prim *Q = prims + list[m]; if (Q->type == P_SHELL) continue; f32 z = primDist(Q, w3, g2, &f2, 0); if (Q->op == O_ADD) D3 = MIN(D3, z); else if (Q->op == O_CUT) D3 = MAX(D3, -z); else D3 = MAX(D3, z); } v[sg] = D3; } gg[i] = (v[0] - v[1]) / (2 * e); }
            /* no component along the opening, the wall is straight there */
            f32 al = gg[0] * P->M[4 * a] + gg[1] * P->M[4 * a + 1] + gg[2] * P->M[4 * a + 2]; for (int i = 0; i < 3; i++) gg[i] -= al * P->M[4 * a + i];
            f32 n = sqf(DOT(gg, gg)); if (n > 0) for (int i = 0; i < 3; i++) gg[i] /= n;
            ii = k << 16; D = -in; continue;
          }
        }
      }
      if (-in > D) { D = -in; if (full) { gg[0] = -gg[0]; gg[1] = -gg[1]; gg[2] = -gg[2]; ii = k << 16 | (ii & 0xffff); } }
      continue;
    }
    f32 d = primDist(P, w, g, &fc, full), r = P->blend;
    int take = 0;
    if (P->op == O_ADD) {
      if (r > 0 && P->type == P_BOX) { /* block on block: an explicit fillet strip, so flush ends stay flat */
        if (d < D) { D = d; gg[0] = g[0]; gg[1] = g[1]; gg[2] = g[2]; ii = k << 16 | fc; }
        for (i32 m = 0; m < l; m++) { Prim *A = prims + list[m]; if (A->type != P_BOX || A->op != O_ADD) continue; f32 n[3]; i32 fi; f32 f = strip(A, P, w, r, n, &fi, list[m], k); if (f < D) { D = f; gg[0] = n[0]; gg[1] = n[1]; gg[2] = n[2]; ii = fi; } }
        if (ii >= 0 && prims[ii >> 16].type == P_BOX) continue;
      }
      f32 c = DOT(gg, g), u = r - D, v = r - d;
      if (r > 0 && u > 0 && v > 0 && c < .98f && c > -.98f && u > c * v && v > c * u) { /* ball of radius r rolling along both surfaces */
        f32 l2 = sqf((u * u + v * v - 2 * u * v * c) / (1 - c * c)), q = 1 / ((1 - c * c) * l2), x = (u - c * v) * q, y = (v - c * u) * q;
        for (int i = 0; i < 3; i++) gg[i] = x * gg[i] + y * g[i];
        D = r - l2; ii = k << 16 | FILLET;
      } else take = d < D;
    } else {
      if (P->op == O_CUT) { d = -d; if (full) { g[0] = -g[0]; g[1] = -g[1]; g[2] = -g[2]; } }
      f32 c = DOT(gg, g), u = r + D, v = r + d;
      if (r > 0 && D < BIG * .5f && u > 0 && v > 0 && c < .98f && c > -.98f && u > c * v && v > c * u) {
        f32 l2 = sqf((u * u + v * v - 2 * u * v * c) / (1 - c * c)), q = 1 / ((1 - c * c) * l2), x = (u - c * v) * q, y = (v - c * u) * q;
        for (int i = 0; i < 3; i++) gg[i] = x * gg[i] + y * g[i];
        D = l2 - r; ii = k << 16 | FILLET;
      } else take = d > D;
    }
    if (take) { D = d; if (full) { gg[0] = g[0]; gg[1] = g[1]; gg[2] = g[2]; ii = k << 16 | fc; } }
  }
  if (full) { G[0] = gg[0]; G[1] = gg[1]; G[2] = gg[2]; *id = ii; }
  return D;
}
static i32 allList[4096], blkList[4096];
NOINL f32 sdfFull(const i32 *list, i32 nl, const f32 *w, f32 *G, i32 *id) { return csg(list, nl, w, G, id, 1); }
NOINL f32 sdfPlain(const i32 *list, i32 nl, const f32 *w) { return csg(list, nl, w, 0, 0, 0); }
static f32 sdf(const i32 *list, i32 nl, const f32 *w) { if (!blends) return sdfPlain(list, nl, w); f32 g[3]; i32 id; return sdfFull(list, nl, w, g, &id); } /* blends need the directions too */
/* primitives that can matter within R of c when only distances up to `band` are of interest */
static i32 cull(const f32 *c, f32 R, f32 band, i32 *out) {
  i32 n = 0; f32 g[3]; i32 f; f32 reach = (R + band + shellReach + blendMax) * 1.01f; /* a fillet needs both of its neighbours */
  for (i32 k = 0; k < nprims; k++) {
    Prim *P = prims + k;
    if (P->type != P_SHELL) { f32 d = primDist(P, c, g, &f, 0); if (P->op == O_AND ? d < -reach : d > reach) continue; }
    out[n++] = k;
  }
  return n;
}
/* bulk evaluation for JS: P(3n) -> D(n), G(3n), id(n) (G, id may be 0) */
void API(q_eval)(const f32 *P, i32 n, f32 *D, f32 *G, i32 *id) {
  for (i32 k = 0; k < nprims; k++) allList[k] = k;
  for (i32 i = 0; i < n; i++) if (G) D[i] = sdfFull(allList, nprims, P + 3 * i, G + 3 * i, id + i); else D[i] = sdf(allList, nprims, P + 3 * i);
}

/* ================================================================ surface: dual contouring ================================================================ */
static u8 patchOf[256][12], patchN[256]; static int tablesReady = 0;
/* edges 0-3 along x at (y,z) = 00 10 01 11 ; 4-7 along y at (x,z) ; 8-11 along z at (x,y). corner c = x + 2y + 4z */
static const u8 EC[12][2] = { { 0, 1 }, { 2, 3 }, { 4, 5 }, { 6, 7 }, { 0, 2 }, { 1, 3 }, { 4, 6 }, { 5, 7 }, { 0, 4 }, { 1, 5 }, { 2, 6 }, { 3, 7 } };
static void makeTables(void) {
  static const u8 FC[6][4] = { { 0, 2, 6, 4 }, { 1, 3, 7, 5 }, { 0, 1, 5, 4 }, { 2, 3, 7, 6 }, { 0, 1, 3, 2 }, { 4, 5, 7, 6 } };
  i32 eOf[8][8];
  for (int e = 0; e < 12; e++) eOf[EC[e][0]][EC[e][1]] = eOf[EC[e][1]][EC[e][0]] = e;
  for (int c = 0; c < 256; c++) {
    int par[12]; for (int e = 0; e < 12; e++) par[e] = e;
    for (int f = 0; f < 6; f++) {
      int cr[4], n = 0, e4[4];
      for (int s = 0; s < 4; s++) { int a = FC[f][s], b = FC[f][(s + 1) & 3]; e4[s] = eOf[a][b]; if ((c >> a & 1) != (c >> b & 1)) cr[n++] = e4[s]; }
      if (n == 2) par[FIND(cr[0])] = FIND(cr[1]);
      else if (n == 4) for (int s = 0; s < 4; s++) if (c >> FC[f][s] & 1) par[FIND(e4[s])] = FIND(e4[(s + 3) & 3]); /* keep the two inside corners apart, the same way from both cells */
    }
    int n = 0, root[12];
    for (int e = 0; e < 12; e++) {
      if ((c >> EC[e][0] & 1) == (c >> EC[e][1] & 1)) { patchOf[c][e] = 255; continue; }
      int r = FIND(e), k = 0; while (k < n && root[k] != r) k++;
      if (k == n) root[n++] = r;
      patchOf[c][e] = k;
    }
    patchN[c] = n;
  }
  tablesReady = 1;
}
/* symmetric 3x3 eigen by cyclic Jacobi: A overwritten by eigenvalues on the diagonal, V columns are vectors */
static void eig3(f64 A[3][3], f64 V[3][3]) {
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) V[i][j] = i == j;
  for (int s = 0; s < 12; s++) {
    f64 off = absd(A[0][1]) + absd(A[0][2]) + absd(A[1][2]);
    if (off < 1e-14 * (absd(A[0][0]) + absd(A[1][1]) + absd(A[2][2])) + 1e-300) break;
    for (int p = 0; p < 2; p++) for (int q = p + 1; q < 3; q++) {
      if (absd(A[p][q]) < 1e-300) continue;
      f64 th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = (th >= 0 ? 1 : -1) / (absd(th) + sqd(th * th + 1)), c = 1 / sqd(t * t + 1), sn = t * c;
      for (int k = 0; k < 3; k++) { f64 a = A[k][p], b = A[k][q]; A[k][p] = c * a - sn * b; A[k][q] = sn * a + c * b; }
      for (int k = 0; k < 3; k++) { f64 a = A[p][k], b = A[q][k]; A[p][k] = c * a - sn * b; A[q][k] = sn * a + c * b; }
      for (int k = 0; k < 3; k++) { f64 a = V[k][p], b = V[k][q]; V[k][p] = c * a - sn * b; V[k][q] = sn * a + c * b; }
    }
  }
}
static struct { i32 nv, nt; f32 *V; i32 *T, *TF; f32 *CN; u8 *rank; f32 *VN; i32 *FL; i32 nfl; f32 vol, area; } sf;
u32 API(q_surfPtr)(i32 k) { void *p[] = { sf.V, sf.T, sf.TF, sf.CN, sf.rank, sf.VN, sf.FL }; return HANDLE(p[k]); }
i32 API(q_surfN)(i32 k) { return k == 0 ? sf.nv : k == 1 ? sf.nt : sf.nfl; }

typedef struct { f32 p[3], n[3]; i32 id; } Cross;
/* solve for the point that fits the planes, falling back to the mean point along directions the planes don't fix. returns the rank */
static int qef(const f32 (*P)[3], const f32 (*Nn)[3], int n, f32 *x, f64 rel) {
  f64 A[3][3] = { { 0 } }, V[3][3], b[3] = { 0, 0, 0 }, m[3] = { 0, 0, 0 };
  for (int i = 0; i < n; i++) for (int a = 0; a < 3; a++) m[a] += P[i][a];
  for (int a = 0; a < 3; a++) m[a] /= n;
  for (int i = 0; i < n; i++) { f64 d = 0; for (int a = 0; a < 3; a++) d += Nn[i][a] * (P[i][a] - m[a]); for (int a = 0; a < 3; a++) { b[a] += Nn[i][a] * d; for (int c = 0; c < 3; c++) A[a][c] += (f64)Nn[i][a] * Nn[i][c]; } }
  eig3(A, V);
  f64 mx = MAX(A[0][0], MAX(A[1][1], A[2][2])); int rk = 0; f64 s[3] = { 0, 0, 0 };
  for (int e = 0; e < 3; e++) if (A[e][e] > rel * mx) { rk++; f64 c = (V[0][e] * b[0] + V[1][e] * b[1] + V[2][e] * b[2]) / A[e][e]; for (int a = 0; a < 3; a++) s[a] += c * V[a][e]; }
  for (int a = 0; a < 3; a++) x[a] = (f32)(m[a] + s[a]);
  return rk;
}

/* builds the surface on a grid of nx*ny*nz cells. World (grid axes) coordinates. returns triangle count */
i32 API(q_surf)(i32 nx, i32 ny, i32 nz, f32 ox, f32 oy, f32 oz, f32 hx, f32 hy, f32 hz) {
  if (!tablesReady) makeTables();
  for (i32 k = 0; k < nprims; k++) allList[k] = k;
  i32 mx = nx + 1, my = ny + 1, mz = nz + 1; i32 NN = mx * my * mz;
  f32 h[3] = { hx, hy, hz }, o[3] = { ox, oy, oz };
  f32 *D = alloc((u64)NN * 4);
  enum { B = 8 };
  i32 bx = (mx + B - 1) / B, by = (my + B - 1) / B, bz = (mz + B - 1) / B;
  f32 half[3] = { hx * (B - 1) * .5f, hy * (B - 1) * .5f, hz * (B - 1) * .5f }, R = sqf(DOT(half, half)), cell = sqf(hx * hx + hy * hy + hz * hz);
  /* distances at the nodes, skipping blocks far from the surface */
  PIECES(K, 0, bz, 1) { OWN_LIST for (i32 J = 0; J < by; J++) for (i32 I = 0; I < bx; I++) {
    f32 c[3] = { ox + (I * B) * hx + half[0], oy + (J * B) * hy + half[1], oz + (K * B) * hz + half[2] };
    i32 nl = cull(c, R, cell * 1.5f * lipschitz, blkList); f32 d = nl ? sdf(blkList, nl, c) : BIG;
    int far = absf(d) > (R + cell * 1.2f) * lipschitz;
    for (i32 k = K * B; k < MIN(mz, K * B + B); k++) for (i32 j = J * B; j < MIN(my, J * B + B); j++) {
      f32 *r = D + mx * (j + my * k); i32 e = MIN(mx, I * B + B);
      if (far) for (i32 i = I * B; i < e; i++) r[i] = d;
      else for (i32 i = I * B; i < e; i++) { f32 p[3] = { ox + i * hx, oy + j * hy, oz + k * hz }; r[i] = sdf(blkList, nl, p); }
    }
  } }
  PIECES_END
#define NI(i, j, k) ((i) + mx * ((j) + my * (k)))
  /* crossings on grid edges */
  i32 *ex = zalloc((u64)NN * 12); i32 step[3] = { 1, mx, mx * my }; i32 nc = 0;
  for (i32 k = 0; k < mz; k++) for (i32 j = 0; j < my; j++) for (i32 i = 0; i < mx; i++) {
    i32 q = NI(i, j, k); int s = D[q] < 0;
    if (i < nx && (D[q + 1] < 0) != s) ex[3 * q] = ++nc;
    if (j < ny && (D[q + mx] < 0) != s) ex[3 * q + 1] = ++nc;
    if (k < nz && (D[q + step[2]] < 0) != s) ex[3 * q + 2] = ++nc;
  }
  Cross *X = alloc((u64)(nc + 1) * sizeof(Cross));
  i32 lastB = -1, nl = 0;
  PIECES(k, 0, mz, 1) { OWN_LIST for (i32 j = 0; j < my; j++) for (i32 i = 0; i < mx; i++) {
    i32 q = NI(i, j, k);
    if (!(ex[3 * q] | ex[3 * q + 1] | ex[3 * q + 2])) continue;
    i32 bk = (i >> 2) + 1024 * ((j >> 2) + 1024 * (k >> 2));
    if (bk != lastB) { lastB = bk; f32 c[3] = { ox + ((i & ~3) + 2) * hx, oy + ((j & ~3) + 2) * hy, oz + ((k & ~3) + 2) * hz }; nl = cull(c, 3.f * sqf(hx * hx + hy * hy + hz * hz), cell * 1.5f * lipschitz, blkList); }
    for (int a = 0; a < 3; a++) {
      i32 e = ex[3 * q + a]; if (!e) continue;
      f32 p0[3] = { ox + i * hx, oy + j * hy, oz + k * hz }, d0 = D[q], d1 = D[q + step[a]], t0 = 0, t1 = 1, t = .5f; Cross *x = X + e;
      for (int it = 0; it < 6; it++) { /* bracketed secant, so kinks in the field don't throw it off */
        t = it == 0 || it == 1 ? t0 + (t1 - t0) * d0 / (d0 - d1) : it & 1 ? t0 + (t1 - t0) * d0 / (d0 - d1) : .5f * (t0 + t1); t = clampf(t, t0 + .001f * (t1 - t0), t1 - .001f * (t1 - t0));
        f32 p[3] = { p0[0], p0[1], p0[2] }; p[a] += t * h[a]; f32 d = sdf(blkList, nl, p);
        if (absf(d) < 1e-5f * h[a]) break;
        if ((d < 0) == (d0 < 0)) { t0 = t; d0 = d; } else { t1 = t; d1 = d; }
      }
      for (int c = 0; c < 3; c++) x->p[c] = p0[c]; x->p[a] += t * h[a];
      sdfFull(blkList, nl, x->p, x->n, &x->id);
    }
  } }
  PIECES_END
  /* one vertex per surface patch per cell */
  i32 *cv = alloc((u64)nx * ny * nz * 4); i32 nv = 0;
#define CI(i, j, k) ((i) + nx * ((j) + ny * (k)))
#define CFG(q) ((D[q] < 0) | (D[q + 1] < 0) << 1 | (D[q + mx] < 0) << 2 | (D[q + mx + 1] < 0) << 3 | (D[q + step[2]] < 0) << 4 | (D[q + step[2] + 1] < 0) << 5 | (D[q + step[2] + mx] < 0) << 6 | (D[q + step[2] + mx + 1] < 0) << 7)
  for (i32 k = 0; k < nz; k++) for (i32 j = 0; j < ny; j++) for (i32 i = 0; i < nx; i++) { i32 q = NI(i, j, k); int c = CFG(q); cv[CI(i, j, k)] = nv; nv += patchN[c]; }
  f32 *V = alloc((u64)(nv + 1) * 12); u8 *rank = alloc(nv + 1); f32 *VN = alloc((u64)(nv + 1) * 36);
  i32 eo[12] = { 0, 3 * mx, 3 * step[2], 3 * (mx + step[2]), 1, 4, 1 + 3 * step[2], 4 + 3 * step[2], 2, 5, 2 + 3 * mx, 5 + 3 * mx };
  lastB = -1;
  PIECES(k, 0, nz, 1) { OWN_LIST for (i32 j = 0; j < ny; j++) for (i32 i = 0; i < nx; i++) {
    i32 q = NI(i, j, k); int c = CFG(q); int np = patchN[c]; if (!np) continue;
    i32 bk = (i >> 2) + 1024 * ((j >> 2) + 1024 * (k >> 2));
    if (bk != lastB) { lastB = bk; f32 cc[3] = { ox + ((i & ~3) + 2) * hx, oy + ((j & ~3) + 2) * hy, oz + ((k & ~3) + 2) * hz }; nl = cull(cc, 3.f * cell, cell * 1.5f * lipschitz, blkList); }
    f32 lo[3] = { ox + i * hx, oy + j * hy, oz + k * hz };
    for (int p = 0; p < np; p++) {
      f32 P[12][3], N[12][3]; int n = 0; i32 v = cv[CI(i, j, k)] + p;
      for (int e = 0; e < 12; e++) if (patchOf[c][e] == p) { Cross *x = X + ex[3 * q + eo[e]]; for (int a = 0; a < 3; a++) { P[n][a] = x->p[a]; N[n][a] = x->n[a]; } n++; }
      f32 x[3]; int rk = qef(P, N, n, x, 0.08);
      f32 m[3] = { 0, 0, 0 }; for (int r = 0; r < n; r++) for (int a = 0; a < 3; a++) m[a] += P[r][a] / n;
      for (int a = 0; a < 3; a++) x[a] = clampf(x[a], lo[a] - .02f * h[a], lo[a] + 1.02f * h[a]);
      f32 g[3]; i32 id;
      if (rk == 1) { for (int it = 0; it < 2; it++) { f32 d = sdfFull(blkList, nl, x, g, &id); if (absf(d) > cell) break; for (int a = 0; a < 3; a++) x[a] -= d * g[a]; } }
      else { /* sharpen: look again at the planes very close to the corner, which matters on curved rims */
        for (int it = 0; it < 2; it++) {
          f32 P2[12][3], N2[12][3]; int ok = 1; f32 near = it ? .02f : .12f;
          for (int r = 0; r < n && ok; r++) { f32 y[3]; for (int a = 0; a < 3; a++) y[a] = x[a] + near * (P[r][a] - x[a]); f32 d = sdfFull(blkList, nl, y, g, &id); if (absf(d) > .5f * cell || DOT(g, N[r]) < .5f) { ok = 0; break; } for (int a = 0; a < 3; a++) { P2[r][a] = y[a] - d * g[a]; N2[r][a] = g[a]; } }
          if (!ok) break;
          f32 y[3]; int r2 = qef(P2, N2, n, y, 0.08); f32 e = 0; for (int a = 0; a < 3; a++) { y[a] = clampf(y[a], lo[a] - .02f * h[a], lo[a] + 1.02f * h[a]); e += (y[a] - x[a]) * (y[a] - x[a]); }
          if (r2 < rk || e > .25f * cell * cell) break;
          for (int a = 0; a < 3; a++) x[a] = y[a];
        }
      }
      for (int a = 0; a < 3; a++) V[3 * v + a] = x[a];
      /* distinct surface directions at the vertex, for shading and for the stress condition */
      f32 *vn = VN + 9 * v; int nd = 0;
      if (rk == 1) { sdfFull(blkList, nl, x, vn, &id); nd = 1; f32 dd = 0; for (int r = 0; r < n; r++) dd += DOT(vn, N[r]); if (dd < 0) for (int a = 0; a < 3; a++) vn[a] = N[0][a]; }
      else for (int r = 0; r < n; r++) { int s = 0; while (s < nd && DOT(vn + 3 * s, N[r]) < .85f) s++; if (s == nd && nd < 3) { for (int a = 0; a < 3; a++) vn[3 * nd + a] = N[r][a]; nd++; } }
      for (int s = 3 * nd; s < 9; s++) vn[s] = 0;
      rank[v] = nd;
    }
  } }
  PIECES_END
  /* a quad around every crossing */
  i32 *T = alloc((u64)(nc + 1) * 24), *TF = alloc((u64)(nc + 1) * 8), *FL = alloc((u64)(nc + 1) * 16); f32 *CN = alloc((u64)(nc + 1) * 72); i32 nt = 0, nfl = 0; f64 vol = 0, area = 0;
  static const u8 QE[3][4] = { { 3, 2, 0, 1 }, { 7, 6, 4, 5 }, { 11, 10, 8, 9 } };
  for (i32 k = 0; k < mz; k++) for (i32 j = 0; j < my; j++) for (i32 i = 0; i < mx; i++) {
    i32 q = NI(i, j, k);
    for (int a = 0; a < 3; a++) {
      i32 e = ex[3 * q + a]; if (!e) continue;
      i32 v[4]; Cross *x = X + e;
      i32 J = a == 0 ? j : i, K = a == 2 ? j : k, nJ = a == 0 ? ny : nx, nK = a == 2 ? ny : nz;
      if (J < 1 || K < 1 || J >= nJ || K >= nK) continue; /* the grid always has an empty margin, so nothing is lost here */
      for (int s = 0; s < 4; s++) { /* cells around the edge: (-,-) (0,-) (0,0) (-,0) */
        i32 dJ = s == 0 || s == 3 ? -1 : 0, dK = s < 2 ? -1 : 0, ci = i, cj = j, ck = k; int ed;
        if (a == 0) { cj += dJ; ck += dK; } else if (a == 1) { ci += dJ; ck += dK; } else { ci += dJ; cj += dK; }
        ed = QE[a][0]; { int hiJ = dJ == -1, hiK = dK == -1; ed = 4 * a + hiJ + 2 * hiK; }
        i32 cq = NI(ci, cj, ck); int c = CFG(cq); v[s] = cv[CI(ci, cj, ck)] + patchOf[c][ed];
      }
      /* outward orientation: from inside to outside along +a when D[q] < 0. (J,K) is right-handed about a for a = 0, 2 and left-handed for a = 1 */
      int flip = (D[q] < 0) == (a == 1);
      if (flip) { i32 t = v[1]; v[1] = v[3]; v[3] = t; }
      f32 *p0 = V + 3 * v[0], *p1 = V + 3 * v[1], *p2 = V + 3 * v[2], *p3 = V + 3 * v[3];
      f32 sc[2]; /* choose the diagonal whose triangles face the way the surface does */
      for (int dg = 0; dg < 2; dg++) {
        f32 *a0 = dg ? p1 : p0, *a1 = dg ? p2 : p1, *a2 = dg ? p3 : p2, *a3 = dg ? p0 : p3, worst = 2;
        for (int t = 0; t < 2; t++) { f32 *b1 = t ? a2 : a1, *b2 = t ? a3 : a2, u[3], w[3]; for (int c = 0; c < 3; c++) { u[c] = b1[c] - a0[c]; w[c] = b2[c] - a0[c]; } f32 n[3] = { u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0] }, l = sqf(DOT(n, n)), s = l > 1e-9f * cell * cell ? DOT(n, x->n) / l : .5f; if (s < worst) worst = s; }
        sc[dg] = worst;
      }
      int dg = sc[1] > sc[0] + 1e-3f; if (absf(sc[1] - sc[0]) <= 1e-3f) { f32 a02 = 0, a13 = 0; for (int c = 0; c < 3; c++) { a02 += (p0[c] - p2[c]) * (p0[c] - p2[c]); a13 += (p1[c] - p3[c]) * (p1[c] - p3[c]); } dg = a13 < a02 * .999f; }
      i32 qd[6]; if (dg) { qd[0] = v[1]; qd[1] = v[2]; qd[2] = v[3]; qd[3] = v[1]; qd[4] = v[3]; qd[5] = v[0]; } else { qd[0] = v[0]; qd[1] = v[1]; qd[2] = v[2]; qd[3] = v[0]; qd[4] = v[2]; qd[5] = v[3]; }
      for (int t = 0; t < 2; t++) {
        i32 *tv = qd + 3 * t; f32 *a0 = V + 3 * tv[0], *a1 = V + 3 * tv[1], *a2 = V + 3 * tv[2], u[3], w[3];
        for (int c = 0; c < 3; c++) { T[3 * nt + c] = tv[c]; u[c] = a1[c] - a0[c]; w[c] = a2[c] - a0[c]; }
        f64 n[3] = { (f64)u[1] * w[2] - (f64)u[2] * w[1], (f64)u[2] * w[0] - (f64)u[0] * w[2], (f64)u[0] * w[1] - (f64)u[1] * w[0] };
        vol += (n[0] * (a0[0] - ox) + n[1] * (a0[1] - oy) + n[2] * (a0[2] - oz)) / 6; area += .5 * sqd(DOT(n, n));
        TF[nt] = x->id;
        for (int c = 0; c < 3; c++) { /* shading normal of each corner: the vertex direction that belongs to this side of an edge */
          f32 *vn = VN + 9 * tv[c]; int nd = rank[tv[c]];
          for (int r = 0; r < 3; r++) CN[9 * nt + 3 * c + r] = nd > 1 ? x->n[r] : vn[r];
        }
        nt++;
      }
    }
    /* sharp lines: two crossings on one grid face with clearly different normals. The line joins the two cells across that face. */
    for (int a = 0; a < 3; a++) {
      i32 b = (a + 1) % 3, c = (a + 2) % 3; i32 pc[3] = { i, j, k }, lim[3] = { nx, ny, nz }; /* face normal to a, spanned by b, c, at the low side of cell (i,j,k) */
      if (pc[a] < 1 || pc[a] >= lim[a] || pc[b] >= lim[b] || pc[c] >= lim[c]) continue;
      i32 e4[4] = { ex[3 * q + b], ex[3 * (q + step[c]) + b], ex[3 * q + c], ex[3 * (q + step[b]) + c] }; int n = 0; i32 cr[4]; int wh[4];
      for (int s = 0; s < 4; s++) if (e4[s]) { wh[n] = s; cr[n++] = e4[s]; }
      if (n != 2 || DOT(X[cr[0]].n, X[cr[1]].n) > .87f) continue;
      i32 q2 = q - step[a], c1 = CI(i, j, k), c0 = c1 - (a == 0 ? 1 : a == 1 ? nx : nx * ny);
      int cfg1 = CFG(q), cfg0 = CFG(q2); int axis = wh[0] < 2 ? b : c, up = wh[0] & 1;
      /* local edge number in each cell for crossing wh[0] */
      int lo3[3] = { 0, 0, 0 }; if (axis == b) lo3[c] = up; else lo3[b] = up;
      int e1, e0_; { int s3[3] = { lo3[0], lo3[1], lo3[2] }; s3[a] = 0; int u1 = axis == 0 ? s3[1] + 2 * s3[2] : axis == 1 ? s3[0] + 2 * s3[2] : s3[0] + 2 * s3[1]; e1 = 4 * axis + u1; s3[a] = 1; u1 = axis == 0 ? s3[1] + 2 * s3[2] : axis == 1 ? s3[0] + 2 * s3[2] : s3[0] + 2 * s3[1]; e0_ = 4 * axis + u1; }
      i32 va = cv[c1] + patchOf[cfg1][e1], vb = cv[c0] + patchOf[cfg0][e0_];
      if (rank[va] > 1 && rank[vb] > 1) { FL[2 * nfl] = va; FL[2 * nfl + 1] = vb; nfl++; }
    }
  }
  sf.nv = nv; sf.nt = nt; sf.V = V; sf.T = T; sf.TF = TF; sf.CN = CN; sf.rank = rank; sf.VN = VN; sf.FL = FL; sf.nfl = nfl; sf.vol = vol; sf.area = area;
  return nt;
}
f32 API(q_surfVol)(void) { return sf.vol; }
f32 API(q_surfArea)(void) { return sf.area; }

/* ================================================================ element matrices ================================================================ */
/* node n of a cell = sx + 2 sy + 4 sz ; unknown = component * 8 + node ; internal mode = 24 + component * 3 + direction */
static f64 H3[3], NU, DM[6][6]; static i32 NC; /* unknowns per node: 3 solid, 1 heat */
static f64 KO[8][33][33], BO[8][6][33], VO; /* per octant: stiffness over all 33, integral of the strain matrix, volume */
static f64 TO_[8][8][8];                    /* heat: per octant */
static f32 K0[24 * 24] __attribute__((aligned(16))), C0[45], AL0[9 * 24]; static f32 T0H[8];
static void strainAt(const f64 *q, f64 B[6][33]) {
  for (int i = 0; i < 6; i++) for (int j = 0; j < 33; j++) B[i][j] = 0;
  for (int a = 0; a < 33; a++) {
    int c; f64 g[3] = { 0, 0, 0 };
    if (a < 24) { int n = a & 7; f64 s[3] = { (f64)(n & 1 ? 1 : -1), (f64)(n & 2 ? 1 : -1), (f64)(n & 4 ? 1 : -1) }; c = a >> 3; for (int d = 0; d < 3; d++) { f64 v = s[d] / 8 * 2 / H3[d]; for (int e = 0; e < 3; e++) if (e != d) v *= 1 + s[e] * q[e]; g[d] = v; } }
    else { int d = (a - 24) % 3; c = (a - 24) / 3; g[d] = -2 * q[d] * 2 / H3[d]; }
    if (c == 0) { B[0][a] = g[0]; B[3][a] = g[1]; B[5][a] = g[2]; } else if (c == 1) { B[1][a] = g[1]; B[3][a] = g[0]; B[4][a] = g[2]; } else { B[2][a] = g[2]; B[4][a] = g[1]; B[5][a] = g[0]; }
  }
}
/* condenses the internal modes of a cell with octant weights w. out: K 24x24, optionally A 9x24 (internal = A u) and m 6x9 (mean strain of the modes, removed so constant stress stays exact) */
static void condense(const f32 *w, f32 *K, f32 *A, f32 *mean) {
  static f32 kuu[24][24], kau[9][24], kaa[9][9], bb[6][24], gb[6][9]; static int init = 0; (void)init;
  /* single precision copies laid out for wide loops */
#ifndef CW_NATIVE
  extern f32 KUU[8][24][24], KAU[8][9][24], KAA[8][9][9], BB[8][6][24], GB[8][6][9];
#endif
  __builtin_memset(kuu, 0, sizeof kuu); __builtin_memset(kau, 0, sizeof kau); __builtin_memset(kaa, 0, sizeof kaa); __builtin_memset(bb, 0, sizeof bb); __builtin_memset(gb, 0, sizeof gb);
  f32 W = 0;
  for (int o = 0; o < 8; o++) {
    f32 s = w[o]; if (s <= 0) continue; W += s;
    for (int i = 0; i < 576; i++) FLAT(kuu)[i] += s * FLAT(KUU[o])[i];
    for (int i = 0; i < 216; i++) FLAT(kau)[i] += s * FLAT(KAU[o])[i];
    for (int i = 0; i < 81; i++) FLAT(kaa)[i] += s * FLAT(KAA[o])[i];
    for (int i = 0; i < 144; i++) FLAT(bb)[i] += s * FLAT(BB[o])[i];
    for (int i = 0; i < 54; i++) FLAT(gb)[i] += s * FLAT(GB[o])[i];
  }
  f32 iv = 1 / (W * (f32)VO), m[6][9], Dm[6][9];
  for (int i = 0; i < 54; i++) FLAT(m)[i] = FLAT(gb)[i] * iv;
  for (int i = 0; i < 6; i++) for (int j = 0; j < 9; j++) { f32 s = 0; for (int k = 0; k < 6; k++) s += (f32)DM[i][k] * m[k][j]; Dm[i][j] = s; }
  for (int i = 0; i < 9; i++) for (int k = 0; k < 6; k++) { f32 s = Dm[k][i]; if (s == 0) continue; for (int j = 0; j < 24; j++) kau[i][j] -= s * bb[k][j]; f32 t = s * W * (f32)VO; for (int j = 0; j < 9; j++) kaa[i][j] -= t * m[k][j]; }
  /* Cholesky kaa = L L^T, Y = L^-1 kau, K = kuu - Y^T Y */
  f32 L[9][9]; f32 tr = 0; for (int i = 0; i < 9; i++) tr += kaa[i][i]; tr *= 1e-5f / 9;
  for (int j = 0; j < 9; j++) {
    f32 s = kaa[j][j] + tr; for (int k = 0; k < j; k++) s -= L[j][k] * L[j][k];
    f32 p = sqf(MAX(s, tr)), ip = 1 / p; L[j][j] = ip;
    for (int i = j + 1; i < 9; i++) { f32 t = kaa[i][j]; for (int k = 0; k < j; k++) t -= L[i][k] * L[j][k]; L[i][j] = t * ip; }
  }
  for (int i = 0; i < 9; i++) { for (int k = 0; k < i; k++) { f32 s = L[i][k]; for (int j = 0; j < 24; j++) kau[i][j] -= s * kau[k][j]; } f32 s = L[i][i]; for (int j = 0; j < 24; j++) kau[i][j] *= s; }
  if (K) { for (int k = 0; k < 9; k++) for (int i = 0; i < 24; i++) { f32 s = kau[k][i]; for (int j = 0; j < 24; j++) kuu[i][j] -= s * kau[k][j]; } __builtin_memcpy(K, kuu, sizeof kuu); }
  if (A) {
    for (int i = 8; i >= 0; i--) { for (int k = i + 1; k < 9; k++) { f32 s = L[k][i]; for (int j = 0; j < 24; j++) kau[i][j] -= s * kau[k][j]; } f32 s = L[i][i]; for (int j = 0; j < 24; j++) kau[i][j] *= s; }
    for (int i = 0; i < 216; i++) A[i] = -FLAT(kau)[i];
    for (int i = 0; i < 54; i++) mean[i] = FLAT(m)[i];
  }
}
f32 KUU[8][24][24], KAU[8][9][24], KAA[8][9][9], BB[8][6][24], GB[8][6][9];
static void setupElement(f64 hx, f64 hy, f64 hz, f64 nu, i32 nc) {
  H3[0] = hx; H3[1] = hy; H3[2] = hz; NU = nu; NC = nc;
  f64 la = nu / ((1 + nu) * (1 - 2 * nu)), mu = 1 / (2 * (1 + nu));
  for (int i = 0; i < 6; i++) for (int j = 0; j < 6; j++) DM[i][j] = i < 3 && j < 3 ? la + (i == j ? 2 * mu : 0) : i == j ? mu : 0;
  VO = hx * hy * hz / 8; const f64 g = .28867513459481287; /* half of 1/sqrt 3 */
  static f64 B[6][33], DB[6][33];
  for (int o = 0; o < 8; o++) {
    __builtin_memset(KO[o], 0, sizeof KO[o]); __builtin_memset(BO[o], 0, sizeof BO[o]); __builtin_memset(TO_[o], 0, sizeof TO_[o]);
    for (int p = 0; p < 8; p++) {
      f64 q[3]; for (int d = 0; d < 3; d++) q[d] = (o >> d & 1 ? .5 : -.5) + (p >> d & 1 ? g : -g);
      f64 dv = VO / 8; strainAt(q, B);
      for (int i = 0; i < 6; i++) for (int j = 0; j < 33; j++) { f64 s = 0; for (int k = 0; k < 6; k++) s += DM[i][k] * B[k][j]; DB[i][j] = s; BO[o][i][j] += B[i][j] * dv; }
      for (int i = 0; i < 33; i++) for (int j = 0; j < 33; j++) { f64 s = 0; for (int k = 0; k < 6; k++) s += B[k][i] * DB[k][j]; KO[o][i][j] += s * dv; }
      for (int i = 0; i < 8; i++) for (int j = 0; j < 8; j++) TO_[o][i][j] += (B[0][i] * B[0][j] + B[3][i] * B[3][j] + B[5][i] * B[5][j]) * dv;
    }
    for (int i = 0; i < 24; i++) for (int j = 0; j < 24; j++) KUU[o][i][j] = KO[o][i][j];
    for (int i = 0; i < 9; i++) { for (int j = 0; j < 24; j++) KAU[o][i][j] = KO[o][24 + i][j]; for (int j = 0; j < 9; j++) KAA[o][i][j] = KO[o][24 + i][24 + j]; }
    for (int i = 0; i < 6; i++) { for (int j = 0; j < 24; j++) BB[o][i][j] = BO[o][i][j]; for (int j = 0; j < 9; j++) GB[o][i][j] = BO[o][i][24 + j]; }
  }
  /* the full cell in double, then its small blocks */
  static f64 K[33][33]; for (int i = 0; i < 33; i++) for (int j = 0; j < 33; j++) { f64 s = 0; for (int o = 0; o < 8; o++) s += KO[o][i][j]; K[i][j] = s; }
  { static f64 S[9][33]; /* the nine modes of a full brick */
    static f64 a[9][9]; for (int i = 0; i < 9; i++) { for (int j = 0; j < 9; j++) a[i][j] = K[24 + i][24 + j]; for (int j = 0; j < 24; j++) S[i][j] = K[24 + i][j]; }
    for (int p = 0; p < 9; p++) for (int i = 0; i < 9; i++) if (i != p) { f64 f = a[i][p] / a[p][p]; for (int j = 0; j < 9; j++) a[i][j] -= f * a[p][j]; for (int j = 0; j < 24; j++) S[i][j] -= f * S[p][j]; }
    for (int i = 0; i < 9; i++) for (int j = 0; j < 24; j++) AL0[24 * i + j] = -S[i][j] / a[i][i];
  }
  for (int p = 32; p >= 24; p--) for (int i = 0; i < p; i++) { f64 f = K[i][p] / K[p][p]; for (int j = 0; j <= p; j++) K[i][j] -= f * K[p][j]; }
  for (int i = 0; i < 24; i++) for (int j = 0; j < 24; j++) K0[24 * i + j] = K[i][j];
#define HAD(p, a) ((__builtin_popcount((p) & ~(a)) & 1) ? -1. : 1.)
  /* p = px + 2 py + 4 pz. order: normal strains 0-5, shears xy xz yz 6-14, bending 15-23, twist 24-29, last three 30-32 */
  C0[0] = KH(0, 1, 0, 1); C0[1] = KH(0, 1, 1, 2); C0[2] = KH(0, 1, 2, 4); C0[3] = KH(1, 2, 1, 2); C0[4] = KH(1, 2, 2, 4); C0[5] = KH(2, 4, 2, 4);
  C0[6] = KH(0, 2, 0, 2); C0[7] = KH(0, 2, 1, 1); C0[8] = KH(1, 1, 1, 1);
  C0[9] = KH(0, 4, 0, 4); C0[10] = KH(0, 4, 2, 1); C0[11] = KH(2, 1, 2, 1);
  C0[12] = KH(1, 4, 1, 4); C0[13] = KH(1, 4, 2, 2); C0[14] = KH(2, 2, 2, 2);
  C0[15] = KH(1, 3, 1, 3); C0[16] = KH(1, 3, 2, 5); C0[17] = KH(2, 5, 2, 5);
  C0[18] = KH(0, 3, 0, 3); C0[19] = KH(0, 3, 2, 6); C0[20] = KH(2, 6, 2, 6);
  C0[21] = KH(0, 5, 0, 5); C0[22] = KH(0, 5, 1, 6); C0[23] = KH(1, 6, 1, 6);
  C0[24] = KH(0, 6, 0, 6); C0[25] = KH(0, 6, 1, 5); C0[26] = KH(0, 6, 2, 3); C0[27] = KH(1, 5, 1, 5); C0[28] = KH(1, 5, 2, 3); C0[29] = KH(2, 3, 2, 3);
  C0[30] = KH(0, 7, 0, 7); C0[31] = KH(1, 7, 1, 7); C0[32] = KH(2, 7, 2, 7);
  if (nc == 1) for (int p = 0; p < 8; p++) { f64 s = 0; for (int a = 0; a < 8; a++) for (int b = 0; b < 8; b++) { f64 t = 0; for (int o = 0; o < 8; o++) t += TO_[o][a][b]; s += HAD(p, a) * t * HAD(p, b); } T0H[p] = s / 64; }
}

/* ================================================================ grid levels ================================================================ */
typedef struct {
  i32 nx, ny, nz, my; f32 h, s;  /* h = 2^level in finest cells ; s = matrix scale of this level */
  i32 N;                         /* stored nodes */
  i32 *row, *r0, *r1;            /* per node row: index of its node 0 (may be virtual), first and one-past-last stored node */
  f32 *fill;                     /* nx*ny*nz fraction of each cell that is solid */
  f32 *w; i32 ws;                /* weight for the shared matrix, zero where the cell has its own ; row stride */
  i32 *c0, *c1;                  /* active cells per cell row */
  i32 nd; i32 *dc, *dn, *dm; u64 *doct; u8 *held; i32 nmat; f32 *mat; /* cells with their own matrix: cell, 4 node indices, matrix number */
  i32 *slot;                     /* cell -> own-matrix number or -1 */
  f32 *dinv, *mass, *b, *x, *r, *d, *t; f32 lam, sig;
} Level;
static Level LV[12]; static i32 nlev;
static f64 *cholA; static i32 cholN, cholW; static i32 *cholMap;
static i32 deg = 2; static f32 spread = 10;

static i32 *ncut_cell; static u64 *ncut_oct; static i32 ncutN;
/* fraction of a box on the inside of a plane: signed distance d of its centre, n = unit normal times the box sides */
static f32 planeFrac(f32 d, const f32 *n) {
  f64 z = MAX(absf(n[0]), MAX(absf(n[1]), absf(n[2]))) + 1e-30, a[3] = { MAX(absf(n[0]) / z, 2e-3), MAX(absf(n[1]) / z, 2e-3), MAX(absf(n[2]) / z, 2e-3) }, s = a[0] + a[1] + a[2], t = -d / z + .5 * s;
  if (t <= 0) return 0; if (t >= s) return 1;
  f64 v = CU(t) - CU(t - a[0]) - CU(t - a[1]) - CU(t - a[2]) + CU(t - a[0] - a[1]) + CU(t - a[0] - a[2]) + CU(t - a[1] - a[2]);
  v /= 6 * a[0] * a[1] * a[2]; return v < 0 ? 0 : v > 1 ? 1 : (f32)v;
}
static void pushCut(i32 cell, const f32 *f) { u64 o = 0; for (int i = 0; i < 8; i++) { i32 v = (i32)(f[i] * 255.f + .5f); v = v < 0 ? 0 : v > 255 ? 255 : v; o |= (u64)v << (8 * i); } ncut_cell[ncutN] = cell; ncut_oct[ncutN++] = o; }

/* cells of the finest grid. World coordinates in, fill and octant fractions out */
static struct { f32 o[3], h[3]; } gw;
static void raster(Level *L) {
  i32 nx = L->nx, ny = L->ny, nz = L->nz; f32 hx = gw.h[0], hy = gw.h[1], hz = gw.h[2]; enum { B = 8 };
  f32 half[3] = { hx * B * .5f, hy * B * .5f, hz * B * .5f }, R = sqf(DOT(half, half)), hd = .5f * sqf(hx * hx + hy * hy + hz * hz), hm = MAX(hx, MAX(hy, hz));
  /* pass 1 marks cells near the surface, pass 2 measures them */
  i32 nb = 0;
  PIECES(K, 0, nz, B) { OWN_LIST for (i32 J = 0; J < ny; J += B) for (i32 I = 0; I < nx; I += B) {
    f32 c[3] = { gw.o[0] + I * hx + half[0], gw.o[1] + J * hy + half[1], gw.o[2] + K * hz + half[2] };
    i32 nl = cull(c, R, 2 * hd * lipschitz, blkList); f32 d = nl ? sdf(blkList, nl, c) : BIG; int far = absf(d) > (R + hd) * lipschitz;
    for (i32 k = K; k < MIN(nz, K + B); k++) for (i32 j = J; j < MIN(ny, J + B); j++) { f32 *f = L->fill + nx * (j + ny * k); i32 e = MIN(nx, I + B);
      if (far) for (i32 i = I; i < e; i++) f[i] = d < 0;
      else for (i32 i = I; i < e; i++) { f32 p[3] = { gw.o[0] + (i + .5f) * hx, gw.o[1] + (j + .5f) * hy, gw.o[2] + (k + .5f) * hz }, v = sdf(blkList, nl, p); if (absf(v) > hd * lipschitz * 1.0005f) f[i] = v < 0; else { f[i] = .5f; NEAR_CELL; } } }
  } }
  PIECES_END
#ifdef CW_NATIVE
  nb = countNear(L);
#endif
  ncut_cell = alloc((u64)(nb + 1) * 4); ncut_oct = alloc((u64)(nb + 1) * 8); ncutN = 0; i32 lastB = -1, nl = 0;
  PIECES(k, 0, nz, 1) { OWN_LIST OWN_CUTS(k) for (i32 j = 0; j < ny; j++) for (i32 i = 0; i < nx; i++) {
    i32 q = i + nx * (j + ny * k); if (L->fill[q] != .5f) continue;
    i32 bk = (i >> 2) + 1024 * ((j >> 2) + 1024 * (k >> 2));
    if (bk != lastB) { lastB = bk; f32 c[3] = { gw.o[0] + ((i & ~3) + 2) * hx, gw.o[1] + ((j & ~3) + 2) * hy, gw.o[2] + ((k & ~3) + 2) * hz }; nl = cull(c, 4.1f * hd, 2 * hd * lipschitz, blkList); }
    f32 v[8], f[8], c[3] = { gw.o[0] + (i + .5f) * hx, gw.o[1] + (j + .5f) * hy, gw.o[2] + (k + .5f) * hz };
    for (int o = 0; o < 8; o++) { f32 p[3] = { c[0] + (o & 1 ? .25f : -.25f) * hx, c[1] + (o & 2 ? .25f : -.25f) * hy, c[2] + (o & 4 ? .25f : -.25f) * hz }; v[o] = sdf(blkList, nl, p); }
    /* gradient per unit length from the eight samples */
    f32 g[3] = { ((v[1] - v[0]) + (v[3] - v[2]) + (v[5] - v[4]) + (v[7] - v[6])) / (2 * hx), ((v[2] - v[0]) + (v[3] - v[1]) + (v[6] - v[4]) + (v[7] - v[5])) / (2 * hy), ((v[4] - v[0]) + (v[5] - v[1]) + (v[6] - v[2]) + (v[7] - v[3])) / (2 * hz) };
    f32 gl = sqf(DOT(g, g)), bend = 0, mean = 0; for (int o = 0; o < 8; o++) mean += v[o] * .125f;
    for (int o = 0; o < 8; o++) { f32 e = absf(v[o] - mean - .25f * ((o & 1 ? g[0] * hx : -g[0] * hx) + (o & 2 ? g[1] * hy : -g[1] * hy) + (o & 4 ? g[2] * hz : -g[2] * hz))); if (e > bend) bend = e; }
    f32 sum = 0;
    if (absf(gl - 1) < .03f && bend < .03f * hm) { /* locally flat: exact cut of each octant. Octants are boxes, so scale the normal by their sides */
      f32 n2[3] = { g[0] * hx * .5f, g[1] * hy * .5f, g[2] * hz * .5f };
      for (int o = 0; o < 8; o++) { f[o] = planeFrac(v[o], n2); sum += f[o]; }
    } else for (int o = 0; o < 8; o++) { /* an edge or tight curve: sample 3x3x3 in the octant */
      f32 s = 0; f32 p0[3] = { c[0] + (o & 1 ? .25f : -.25f) * hx, c[1] + (o & 2 ? .25f : -.25f) * hy, c[2] + (o & 4 ? .25f : -.25f) * hz };
      if (absf(v[o]) > .5f * hd * lipschitz) { f[o] = v[o] < 0; sum += f[o]; continue; }
      f32 a = hm / 6;
      for (int z = -1; z < 2; z++) for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) { f32 p[3] = { p0[0] + x * hx / 6, p0[1] + y * hy / 6, p0[2] + z * hz / 6 }; s += clampf(.5f - sdf(blkList, nl, p) / a, 0, 1); }
      f[o] = s / 27; sum += f[o];
    }
    sum *= .125f;
    if (sum < .004f) L->fill[q] = 0; else if (sum > .9985f) L->fill[q] = 1; else { PUT_CUT(q, f); L->fill[q] = sum; }
  } }
  PIECES_END
#ifdef CW_NATIVE
  packCuts(L);
#endif
}
static void coarsen(Level *F, Level *L) { /* octant weight of a coarse cell = fill of the finer cell sitting there */
  i32 nx = L->nx, ny = L->ny, nz = L->nz, cap = 0;
#ifdef CW_NATIVE
  halve(F, L);
  return;
#endif
  for (i32 pass = 0; pass < 2; pass++) {
    i32 n = 0;
    for (i32 k = 0; k < nz; k++) for (i32 j = 0; j < ny; j++) for (i32 i = 0; i < nx; i++) {
      f32 f[8], s = 0;
      for (int o = 0; o < 8; o++) { i32 a = 2 * i + (o & 1), b = 2 * j + (o >> 1 & 1), c = 2 * k + (o >> 2); f[o] = a < F->nx && b < F->ny && c < F->nz ? F->fill[a + F->nx * (b + F->ny * c)] : 0; s += f[o]; }
      s *= .125f; i32 q = i + nx * (j + ny * k);
      if (pass == 0) { L->fill[q] = s; if (s > 0 && s < .9999f) cap++; }
      else if (s > 0 && s < .9999f) { pushCut(q, f); n++; }
    }
    if (pass == 0) { ncut_cell = alloc((u64)(cap + 1) * 4); ncut_oct = alloc((u64)(cap + 1) * 8); ncutN = 0; }
  }
}
/* numbering: each row of nodes along x stores one run that covers its active cells, so neighbours are always found by adding to a row start */
static void number(Level *L) {
  i32 nx = L->nx, ny = L->ny, nz = L->nz, my = ny + 1; L->my = my;
  L->c0 = alloc((u64)ny * nz * 4); L->c1 = alloc((u64)ny * nz * 4); i32 nr = my * (nz + 1); L->row = alloc((u64)nr * 4); L->r0 = alloc((u64)nr * 4); L->r1 = alloc((u64)nr * 4);
  for (i32 r = 0; r < nr; r++) { L->r0[r] = 1 << 30; L->r1[r] = 0; }
  for (i32 k = 0; k < nz; k++) for (i32 j = 0; j < ny; j++) {
    f32 *f = L->fill + nx * (j + ny * k); i32 a = 0, b = nx; while (a < nx && f[a] <= 0) a++; while (b > a && f[b - 1] <= 0) b--;
    L->c0[j + ny * k] = a; L->c1[j + ny * k] = b; if (a >= b) continue;
    for (int s = 0; s < 4; s++) { i32 r = j + (s & 1) + my * (k + (s >> 1)); L->r0[r] = MIN(L->r0[r], a); L->r1[r] = MAX(L->r1[r], b + 1); }
  }
  i32 n = 0; for (i32 r = 0; r < nr; r++) { if (L->r1[r] == 0) L->r0[r] = 0; L->row[r] = n - L->r0[r]; n += L->r1[r] - L->r0[r]; }
  L->N = n;
}
#define ROWS(L, j, k) i32 ra = (L)->row[(j) + (L)->my * (k)], rb = (L)->row[(j) + 1 + (L)->my * (k)], rc = (L)->row[(j) + (L)->my * ((k) + 1)], rd = (L)->row[(j) + 1 + (L)->my * ((k) + 1)]

/* ================================================================ supports and loads on the surface ================================================================ */
/* A sample is a small piece of surface. Conditions: traction t = t0 + w x (p - c) - pn n ; stiffness beta along all axes, along n, or along chosen axes ; target value g */
typedef struct { i32 kind; f32 c[3], r; f32 t0[3], w[3], wc[3], pn; f32 beta; f32 ax[3]; f32 g[3]; } Bc; /* kind bit0 traction, bit1 stiffness: all axes given by ax, bit2 stiffness along the normal */
typedef struct { f32 p[3], n[3], a; i32 bc; } Samp;
static Bc *bcs; static i32 nbc, nsm; static Samp *sm;
i32 API(q_bcSize)(void) { return sizeof(Bc) / 4; }
/* tris: pairs (triangle, condition). stats out: per condition area, centroid, second moments (xx yy zz xy yz xz) about the origin, mean normal */
i32 API(q_samples)(Bc *b, i32 n, const i32 *pairs, i32 np, f32 size, f64 *stats) {
  bcs = b; nbc = n; nsm = 0; i32 cap = 0;
  for (i32 pass = 0; pass < 2; pass++) {
    if (pass) sm = alloc((u64)(cap + 1) * sizeof(Samp));
    for (i32 q = 0; q < np; q++) {
      i32 t = pairs[2 * q], c = pairs[2 * q + 1]; f32 *a = sf.V + 3 * sf.T[3 * t], *p1 = sf.V + 3 * sf.T[3 * t + 1], *p2 = sf.V + 3 * sf.T[3 * t + 2], u[3], v[3], e = 0;
      for (int i = 0; i < 3; i++) { u[i] = p1[i] - a[i]; v[i] = p2[i] - a[i]; }
      f32 d0 = DOT(u, u), d1 = DOT(v, v), d2 = d0 + d1 - 2 * DOT(u, v); e = sqf(MAX(d0, MAX(d1, d2)));
      i32 m = (i32)(e / size) + 1; m = m > 12 ? 12 : m; if (b[c].r > 0) m = MAX(m, 4);
      if (!pass) { cap += m * m; continue; }
      f32 nn[3] = { u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0] }, l = sqf(DOT(nn, nn)); if (l <= 0) continue;
      f32 *cn = sf.CN + 9 * t, ar = .5f * l / (m * m);
      for (i32 i = 0; i < m; i++) for (i32 j = 0; j < 2 * (m - i) - 1; j++) {
        f32 s = (i + (j & 1 ? 2.f / 3 : 1.f / 3)) / m, r = ((j >> 1) + (j & 1 ? 2.f / 3 : 1.f / 3)) / m; Samp *S = sm + nsm; f32 nl = 0;
        for (int d = 0; d < 3; d++) { S->p[d] = a[d] + s * u[d] + r * v[d]; S->n[d] = (1 - s - r) * cn[d] + s * cn[3 + d] + r * cn[6 + d]; nl += S->n[d] * S->n[d]; }
        if (b[c].r > 0) { f32 z = 0; for (int d = 0; d < 3; d++) z += (S->p[d] - b[c].c[d]) * (S->p[d] - b[c].c[d]); if (z > b[c].r * b[c].r) continue; }
        nl = 1 / sqf(nl); for (int d = 0; d < 3; d++) S->n[d] *= nl; S->a = ar; S->bc = c; nsm++;
        f64 *st = stats + 13 * c; st[0] += ar; for (int d = 0; d < 3; d++) { st[1 + d] += (f64)ar * S->p[d]; st[4 + d] += (f64)ar * S->p[d] * S->p[d]; st[7 + d] += (f64)ar * S->p[d] * S->p[(d + 1) % 3]; st[10 + d] += ar * S->n[d]; }
      }
    }
  }
  return nsm;
}
/* the cell that carries a sample, moving inwards if the one at the surface is empty; q = shape coordinates in 0..1 */
static i32 cellOf(Level *L, const f32 *pw, const f32 *n, f32 *q, i32 *ic) {
  f32 h[3] = { gw.h[0] * L->h, gw.h[1] * L->h, gw.h[2] * L->h };
  for (int tr = 0; tr < 9; tr++) {
    f32 s = tr == 0 ? .004f : tr * .3f; i32 c[3]; int ok = 1; i32 lim[3] = { L->nx, L->ny, L->nz };
    for (int d = 0; d < 3; d++) { f32 g = (pw[d] - gw.o[d]) / h[d] - s * n[d]; c[d] = floori(g); if (c[d] < 0) c[d] = 0; if (c[d] >= lim[d]) c[d] = lim[d] - 1; if (absf(g - c[d] - .5f) > 1.6f) ok = 0; }
    i32 k = c[0] + L->nx * (c[1] + L->ny * c[2]); if (!ok || L->fill[k] <= 0) continue;
    for (int d = 0; d < 3; d++) { ic[d] = c[d]; q[d] = clampf((pw[d] - gw.o[d]) / h[d] - c[d], 0, 1); }
    return k;
  }
  /* nothing straight inwards (rims, thin edges): the closest neighbour that holds material */
  i32 c[3], lim[3] = { L->nx, L->ny, L->nz }, best = -1; f32 g[3], bd = 1e9f; for (int d = 0; d < 3; d++) { g[d] = (pw[d] - gw.o[d]) / h[d]; c[d] = floori(g[d]); }
  for (int t = 0; t < 27; t++) { i32 a[3] = { c[0] + t % 3 - 1, c[1] + t / 3 % 3 - 1, c[2] + t / 9 - 1 }; f32 s = 0; int ok = 1; for (int d = 0; d < 3; d++) { if (a[d] < 0 || a[d] >= lim[d]) ok = 0; f32 e = g[d] - clampf(g[d], a[d], a[d] + 1); s += e * e; } if (!ok) continue; i32 k = a[0] + L->nx * (a[1] + L->ny * a[2]); s += .01f * (1 - L->fill[k]); if (L->fill[k] > 0 && s < bd) { bd = s; best = k; for (int d = 0; d < 3; d++) ic[d] = a[d]; } }
  if (best >= 0) for (int d = 0; d < 3; d++) q[d] = clampf(g[d] - ic[d], 0, 1);
  return best;
}
INL void shp(const f32 *q, f32 *N) { for (int a = 0; a < 8; a++) N[a] = (a & 1 ? q[0] : 1 - q[0]) * (a & 2 ? q[1] : 1 - q[1]) * (a & 4 ? q[2] : 1 - q[2]); }

/* ================================================================ own-matrix cells ================================================================ */
static void buildCells(Level *L) {
  i32 nx = L->nx, ny = L->ny, nz = L->nz, m = 8 * NC, mm = m * m; i32 nc = nx * ny * nz;
  L->slot = alloc((u64)nc * 4); for (i32 i = 0; i < nc; i++) L->slot[i] = -1;
  /* which full cells also need one because a support crosses them */
  u8 *touch = zalloc(nc); f32 q[3]; i32 ic[3]; i32 extra = 0;
  for (i32 s = 0; s < nsm; s++) if (bcs[sm[s].bc].kind & 6) { i32 c = cellOf(L, sm[s].p, sm[s].n, q, ic); if (c >= 0 && !touch[c]) { touch[c] = 1; extra++; } }
  i32 cap = ncutN + extra; L->dc = alloc((u64)(cap + 1) * 4); L->dn = alloc((u64)(cap + 1) * 16); L->dm = alloc((u64)(cap + 1) * 4); L->doct = alloc((u64)(cap + 1) * 8); L->held = zalloc(cap + 1); i32 nd = 0;
  for (i32 i = 0; i < ncutN; i++) { L->dc[nd] = ncut_cell[i]; L->doct[nd] = ncut_oct[i]; L->slot[ncut_cell[i]] = nd; nd++; }
  for (i32 c = 0; c < nc; c++) if (touch[c] && L->slot[c] < 0) { L->dc[nd] = c; L->doct[nd] = ~0ull; L->slot[c] = nd; nd++; }
  L->nd = nd;
  L->ws = nx + 8; L->w = zalloc((u64)L->ws * ny * nz * 4);
  POINTS(r, ny * nz) for (i32 i = L->c0[r]; i < L->c1[r]; i++) L->w[r * L->ws + i] = L->slot[r * nx + i] < 0 ? L->fill[r * nx + i] : 0;
  POINTS_END
  /* flat faces give long runs of cells with the same octants: share their matrix. Cells with supports are never shared. */
  u32 hs = 1; while (hs < (u32)nd * 2 + 16) hs <<= 1; i32 *ht = alloc((u64)hs * 4); for (u32 i = 0; i < hs; i++) ht[i] = -1;
  i32 *first = alloc((u64)(nd + 1) * 4); i32 nm = 0;
  for (i32 e = 0; e < nd; e++) {
    i32 c = L->dc[e], i = c % nx, j = c / nx % ny, k = c / nx / ny; ROWS(L, j, k); L->dn[4 * e] = ra + i; L->dn[4 * e + 1] = rb + i; L->dn[4 * e + 2] = rc + i; L->dn[4 * e + 3] = rd + i;
    if (touch[c]) { L->held[e] = 1; first[nm] = e; L->dm[e] = nm++; continue; }
    u64 o = L->doct[e]; u32 p = (u32)((o * 0x9E3779B97F4A7C15ull) >> 32) & (hs - 1);
    while (ht[p] >= 0 && L->doct[ht[p]] != o) p = (p + 1) & (hs - 1);
    if (ht[p] < 0) { ht[p] = e; first[nm] = e; L->dm[e] = nm++; } else L->dm[e] = L->dm[ht[p]];
  }
  L->nmat = nm; L->mat = alloc((u64)nm * mm * 4 + 64);
  PIECES(k, 0, nm, 1) {
    f32 *K = L->mat + (u64)k * mm, w[8]; u64 o = L->doct[first[k]];
    for (int i = 0; i < 8; i++) w[i] = MAX((f32)(o >> (8 * i) & 255) / 255.f, 1.5e-3f);
    if (NC == 3) { if (o == ~0ull) __builtin_memcpy(K, K0, sizeof K0); else condense(w, K, 0, 0); }
    else for (int i = 0; i < 64; i++) { f64 s = 0; for (int p = 0; p < 8; p++) s += w[p] * FLAT(TO_[p])[i]; K[i] = s; }
    for (int i = 0; i < mm; i++) K[i] *= L->s;
  }
  PIECES_END
#ifdef CW_NATIVE
  tiles(L);
#endif
  /* supports: stiffness spread over the surface pieces */
  f32 sc = 1 / (gw.h[0] * gw.h[0]);
  for (i32 s = 0; s < nsm; s++) {
    Bc *b = bcs + sm[s].bc; if (!(b->kind & 6)) continue;
    i32 c = cellOf(L, sm[s].p, sm[s].n, q, ic); if (c < 0) continue;
    f32 N[8], *K = L->mat + (u64)L->dm[L->slot[c]] * mm; shp(q, N); f32 f = b->beta * sm[s].a * sc;
    for (int a = 0; a < 8; a++) for (int e = 0; e < 8; e++) { f32 v = f * N[a] * N[e];
      if (NC == 1) { K[8 * a + e] += v; continue; }
      if (b->kind & 2) for (int d = 0; d < 3; d++) K[24 * (8 * d + a) + 8 * d + e] += v * b->ax[d];
      if (b->kind & 4) for (int d = 0; d < 3; d++) for (int g = 0; g < 3; g++) K[24 * (8 * d + a) + 8 * g + e] += v * sm[s].n[d] * sm[s].n[g]; }
  }
}

/* ================================================================ products with the stiffness ================================================================ */
enum { MAXN = 2064 };
#ifndef CW_NATIVE
static f32 tb[12][MAXN] __attribute__((aligned(16))), pb[12][MAXN] __attribute__((aligned(16))), qb[12][MAXN] __attribute__((aligned(16)));
#endif
NOINL void cellsRow3(i32 n, const f32 *restrict w, f32 s) {
  const f32 *restrict a0 = tb[0], *restrict a1 = tb[1], *restrict a2 = tb[2], *restrict a3 = tb[3], *restrict b0 = tb[4], *restrict b1 = tb[5], *restrict b2 = tb[6], *restrict b3 = tb[7], *restrict c0 = tb[8], *restrict c1 = tb[9], *restrict c2 = tb[10], *restrict c3 = tb[11];
#define LD(p) wasm_v128_load((p) + i)
#define L1(p) wasm_v128_load((p) + i + 1)
#define ADD wasm_f32x4_add
#define SUB wasm_f32x4_sub
#define MUL wasm_f32x4_mul
  v128_t k[33]; for (int j = 0; j < 33; j++) k[j] = wasm_f32x4_splat(C0[j] * s);
  for (i32 i = 0; i < n; i += QW) {
    v128_t W = LD(w), p, r;
    /* sums (S) and differences (D) along x of the four y,z products of each component */
#define SD(nm, arr) v128_t nm##l = LD(arr), nm##h = L1(arr), nm##S = ADD(nm##h, nm##l), nm##D = SUB(nm##h, nm##l); (void)nm##S; (void)nm##D;
    SD(u0, a0) SD(u1, a1) SD(u2, a2) SD(u3, a3) SD(v0, b0) SD(v1, b1) SD(v2, b2) SD(v3, b3) SD(w0, c0) SD(w1, c1) SD(w2, c2) SD(w3, c3)
#define PUT(row, fs, fd) wasm_v128_store(pb[row] + i, SUB(fs, fd)); wasm_v128_store(qb[row] + i, ADD(fs, fd));
    /* normal strains: u D0, v S1, w S2 */
    v128_t fu0D = MUL(W, ADD(ADD(MUL(k[0], u0D), MUL(k[1], v1S)), MUL(k[2], w2S))), fv1S = MUL(W, ADD(ADD(MUL(k[1], u0D), MUL(k[3], v1S)), MUL(k[4], w2S))), fw2S = MUL(W, ADD(ADD(MUL(k[2], u0D), MUL(k[4], v1S)), MUL(k[5], w2S)));
    /* shears */
    v128_t fu1S = MUL(W, ADD(MUL(k[6], u1S), MUL(k[7], v0D))), fv0D = MUL(W, ADD(MUL(k[7], u1S), MUL(k[8], v0D)));
    v128_t fu2S = MUL(W, ADD(MUL(k[9], u2S), MUL(k[10], w0D))), fw0D = MUL(W, ADD(MUL(k[10], u2S), MUL(k[11], w0D)));
    v128_t fv2S = MUL(W, ADD(MUL(k[12], v2S), MUL(k[13], w1S))), fw1S = MUL(W, ADD(MUL(k[13], v2S), MUL(k[14], w1S)));
    /* bending */
    v128_t fv1D = MUL(W, ADD(MUL(k[15], v1D), MUL(k[16], w2D))), fw2D = MUL(W, ADD(MUL(k[16], v1D), MUL(k[17], w2D)));
    v128_t fu1D = MUL(W, ADD(MUL(k[18], u1D), MUL(k[19], w3S))), fw3S = MUL(W, ADD(MUL(k[19], u1D), MUL(k[20], w3S)));
    v128_t fu2D = MUL(W, ADD(MUL(k[21], u2D), MUL(k[22], v3S))), fv3S = MUL(W, ADD(MUL(k[22], u2D), MUL(k[23], v3S)));
    /* twist */
    v128_t fu3S = MUL(W, ADD(ADD(MUL(k[24], u3S), MUL(k[25], v2D)), MUL(k[26], w1D))), fv2D = MUL(W, ADD(ADD(MUL(k[25], u3S), MUL(k[27], v2D)), MUL(k[28], w1D))), fw1D = MUL(W, ADD(ADD(MUL(k[26], u3S), MUL(k[28], v2D)), MUL(k[29], w1D)));
    v128_t fu3D = MUL(W, MUL(k[30], u3D)), fv3D = MUL(W, MUL(k[31], v3D)), fw3D = MUL(W, MUL(k[32], w3D));
    v128_t z = wasm_f32x4_const(0, 0, 0, 0); (void)p; (void)r;
    PUT(0, z, fu0D) PUT(1, fu1S, fu1D) PUT(2, fu2S, fu2D) PUT(3, fu3S, fu3D)
    PUT(4, z, fv0D) PUT(5, fv1S, fv1D) PUT(6, fv2S, fv2D) PUT(7, fv3S, fv3D)
    PUT(8, z, fw0D) PUT(9, fw1S, fw1D) PUT(10, fw2S, fw2D) PUT(11, fw3S, fw3D)
  }
}
NOINL void cellsRow1(i32 n, const f32 *restrict w, f32 s) {
  v128_t k[8]; for (int j = 0; j < 8; j++) k[j] = wasm_f32x4_splat(T0H[j] * s);
  for (i32 i = 0; i < n; i += QW) { v128_t W = LD(w);
    for (int c = 0; c < 4; c++) { v128_t l = LD(tb[c]), h = L1(tb[c]), fS = MUL(W, MUL(k[2 * c], ADD(h, l))), fD = MUL(W, MUL(k[2 * c + 1], SUB(h, l))); wasm_v128_store(pb[c] + i, SUB(fS, fD)); wasm_v128_store(qb[c] + i, ADD(fS, fD)); } }
}
NOINL void toRows(i32 n, const f32 *restrict xa, const f32 *restrict xb, const f32 *restrict xc, const f32 *restrict xd, f32 *restrict t0, f32 *restrict t1, f32 *restrict t2, f32 *restrict t3) {
  for (i32 i = 0; i <= n; i++) { f32 A = xa[i] + xb[i], B = xb[i] - xa[i], C = xc[i] + xd[i], E = xd[i] - xc[i]; t0[i] = A + C; t1[i] = B + E; t2[i] = C - A; t3[i] = E - B; }
}
NOINL void fromRows(i32 n, int c, f32 *restrict ya, f32 *restrict yb, f32 *restrict yc, f32 *restrict yd) {
  f32 *restrict t0 = tb[4 * c], *restrict t1 = tb[4 * c + 1], *restrict t2 = tb[4 * c + 2], *restrict t3 = tb[4 * c + 3];
  for (int s = 0; s < 4; s++) { f32 *restrict t = tb[4 * c + s], *restrict p = pb[4 * c + s], *restrict q = qb[4 * c + s]; p[n] = 0; t[0] = p[0]; for (i32 i = 1; i <= n; i++) t[i] = p[i] + q[i - 1]; }
  for (i32 i = 0; i <= n; i++) { f32 A = t0[i] - t2[i], B = t1[i] - t3[i], C = t0[i] + t2[i], E = t1[i] + t3[i]; ya[i] += A - B; yb[i] += A + B; yc[i] += C - E; yd[i] += C + E; }
}
#ifndef CW_NATIVE
/* takes the mean out of each component's eight values */
INL void level8(f32 *u) {
  for (int c = 0; c < NC; c++) { v128_t a = wasm_v128_load(u + 8 * c), b = wasm_v128_load(u + 8 * c + 4), s = ADD(a, b); s = ADD(s, wasm_i32x4_shuffle(s, s, 2, 3, 0, 1)); s = ADD(s, wasm_i32x4_shuffle(s, s, 1, 0, 3, 2)); s = MUL(s, wasm_f32x4_const_splat(.125f)); wasm_v128_store(u + 8 * c, SUB(a, s)); wasm_v128_store(u + 8 * c + 4, SUB(b, s)); }
}
/* y = m*m matrix times x, column by column */
INL void dense24(const f32 *K, const f32 *x, f32 *y) {
  v128_t a[6]; for (int i = 0; i < 6; i++) a[i] = wasm_f32x4_const(0, 0, 0, 0);
  for (int j = 0; j < 24; j++) { v128_t s = wasm_v128_load32_splat(x + j); const f32 *k = K + 24 * j; for (int i = 0; i < 6; i++) a[i] = ADD(a[i], MUL(s, wasm_v128_load(k + 4 * i))); }
  for (int i = 0; i < 6; i++) wasm_v128_store(y + 4 * i, a[i]);
}
INL void dense8(const f32 *K, const f32 *x, f32 *y) {
  v128_t a = wasm_f32x4_const(0, 0, 0, 0), b = a;
  for (int j = 0; j < 8; j++) { v128_t s = wasm_v128_load32_splat(x + j); a = ADD(a, MUL(s, wasm_v128_load(K + 8 * j))); b = ADD(b, MUL(s, wasm_v128_load(K + 8 * j + 4))); }
  wasm_v128_store(y, a); wasm_v128_store(y + 4, b);
}
static void apply(Level *L, const f32 *x, f32 *y) { /* y = A x */
  i32 N = L->N, ny = L->ny, nz = L->nz; __builtin_memset(y, 0, (u64)N * NC * 4);
  for (i32 k = 0; k < nz; k++) for (i32 j = 0; j < ny; j++) {
    i32 r = j + ny * k, a = L->c0[r], n = L->c1[r] - a; if (n <= 0) continue; ROWS(L, j, k);
    for (int c = 0; c < NC; c++) { const f32 *X = x + (u64)c * N + a; toRows(n, X + ra, X + rb, X + rc, X + rd, tb[4 * c], tb[4 * c + 1], tb[4 * c + 2], tb[4 * c + 3]); }
    if (NC == 3) cellsRow3(n, L->w + r * L->ws + a, L->s); else cellsRow1(n, L->w + r * L->ws + a, L->s);
    for (int c = 0; c < NC; c++) { f32 *Y = y + (u64)c * N + a; fromRows(n, c, Y + ra, Y + rb, Y + rc, Y + rd); }
  }
  f32 u[24] __attribute__((aligned(16))), v[24] __attribute__((aligned(16)));
  for (i32 e = 0; e < L->nd; e++) {
    const i32 *n = L->dn + 4 * e; i32 m = NC * 8;
    for (int c = 0; c < NC; c++) { const f32 *X = x + (u64)c * N; for (int r = 0; r < 4; r++) { u[8 * c + 2 * r] = X[n[r]]; u[8 * c + 2 * r + 1] = X[n[r] + 1]; } }
    /* rounding in a stored matrix would let a rigid shift of the cell cause force. Shifts are taken out before the product and from the force after it */
    const f32 *K = L->mat + (u64)L->dm[e] * m * m; int inner = !L->held[e];
    if (inner) level8(u);
    if (NC == 3) dense24(K, u, v); else dense8(K, u, v);
    if (inner) level8(v);
    for (int c = 0; c < NC; c++) { f32 *Y = y + (u64)c * N; for (int r = 0; r < 4; r++) { Y[n[r]] += v[8 * c + 2 * r]; Y[n[r] + 1] += v[8 * c + 2 * r + 1]; } }
  }
  if (L->sig != 0) for (int c = 0; c < NC; c++) { const f32 *restrict X = x + (u64)c * N, *restrict M = L->mass; f32 *restrict Y = y + (u64)c * N; f32 s = L->sig; for (i32 i = 0; i < N; i++) Y[i] += s * M[i] * X[i]; }
}
static f64 dot(const f32 *restrict a, const f32 *restrict b, i32 n) { f64 s = 0; for (i32 i = 0; i < n; i += 512) { f32 t = 0; i32 e = MIN(n, i + 512); for (i32 j = i; j < e; j++) t += a[j] * b[j]; s += t; } return s; }
#endif

/* lumped mass, normalised so a full finest cell weighs hx hy hz ; also the diagonal */
static void diagonals(Level *L) {
  i32 N = L->N, nx = L->nx, ny = L->ny; f32 *g = zalloc((u64)N * NC * 4 + 64); L->mass = zalloc((u64)N * 4 + 64); f32 v = (f32)(H3[0] * H3[1] * H3[2]) * L->h * L->h * L->h / 8;
  LAYERS(k, L->nz) for (i32 j = 0; j < ny; j++) { i32 r = j + ny * k; ROWS(L, j, k); i32 rr[4] = { ra, rb, rc, rd };
    for (i32 i = L->c0[r]; i < L->c1[r]; i++) { f32 w = L->w[r * L->ws + i], f = L->fill[r * nx + i]; if (f <= 0) continue; i32 sl = L->slot[r * nx + i];
      for (int s = 0; s < 8; s++) { i32 n = rr[s >> 1] + i + (s & 1); f32 fm = f; if (sl >= 0) { fm = 0; for (int o = 0; o < 8; o++) { f32 q = 1; for (int d = 0; d < 3; d++) q *= (o >> d & 1) == (s >> d & 1) ? 1.5f : .5f; fm += q * (L->doct[sl] >> (8 * o) & 255) / 255.f; } fm *= .125f; } L->mass[n] += v * fm;
        if (w > 0) for (int c = 0; c < NC; c++) g[(u64)c * N + n] += w * L->s * (NC == 3 ? K0[25 * (8 * c + s)] : (T0H[0] + T0H[1] + T0H[2] + T0H[3] + T0H[4] + T0H[5] + T0H[6] + T0H[7])); } } }
  LAYERS_END
  for (i32 e = 0; e < L->nd; e++) { i32 m = 8 * NC; const f32 *K = L->mat + (u64)L->dm[e] * m * m; for (int c = 0; c < NC; c++) for (int s = 0; s < 8; s++) g[(u64)c * N + L->dn[4 * e + (s >> 1)] + (s & 1)] += K[(m + 1) * (8 * c + s)]; }
  L->dinv = g;
}
static void invertDiag(Level *L) { i32 N = L->N; for (int c = 0; c < NC; c++) for (i32 i = 0; i < N; i++) { f32 *g = L->dinv + (u64)c * N + i; f32 v = *g + L->sig * L->mass[i]; *g = v > 0 ? 1 / v : 0; } }

/* largest eigenvalue of D^-1 A by a few power steps; the smoother only needs it within about 10% */
static void powerIter(Level *L, i32 its, f32 start) {
  i32 n = L->N * NC; f32 *x = L->x, *y = L->r; u32 s = 12345; f64 l = start;
  for (i32 i = 0; i < n; i++) { s = s * 1664525u + 1013904223u; x[i] = L->dinv[i] > 0 ? (f32)(i32)s * 4.6566e-10f : 0; }
  for (i32 it = 0; it < its; it++) { f64 a = sqd(dot(x, x, n)); if (a <= 0) break; f32 q = 1 / a; LOOP(i, n) x[i] *= q; LOOP_END apply(L, x, y); LOOP(i, n) x[i] = y[i] * L->dinv[i]; LOOP_END l = sqd(dot(x, x, n)); }
  L->lam = (f32)(l * 1.12);
}

/* ================================================================ multigrid ================================================================ */
#ifndef CW_NATIVE
static f32 row1[MAXN];
static void prolong(Level *C, Level *F, const f32 *restrict xc, f32 *restrict xf) { /* xf += P xc */
  for (int c = 0; c < NC; c++) for (i32 k = 0; k <= F->nz; k++) for (i32 j = 0; j <= F->ny; j++) {
    i32 r = j + F->my * k, a = F->r0[r], b = F->r1[r]; if (a >= b) continue;
    i32 lo = a >> 1, hi = (b >> 1) + 1; f32 *restrict t = row1; for (i32 I = lo; I <= hi; I++) t[I] = 0;
    for (int s = 0; s < 4; s++) { i32 J = (j >> 1) + (s & 1), K = (k >> 1) + (s >> 1); if (((s & 1) && !(j & 1)) || ((s >> 1) && !(k & 1))) continue;
      f32 w = (j & 1 ? .5f : 1) * (k & 1 ? .5f : 1); i32 R = J + C->my * K; i32 p = MAX(lo, C->r0[R]), q = MIN(hi + 1, C->r1[R]); const f32 *restrict X = xc + (u64)c * C->N + C->row[R]; for (i32 I = p; I < q; I++) t[I] += w * X[I]; }
    f32 *restrict Y = xf + (u64)c * F->N + F->row[r];
    for (i32 i = (a + 1) & ~1; i < b; i += 2) Y[i] += t[i >> 1];
    for (i32 i = a | 1; i < b; i += 2) Y[i] += .5f * (t[i >> 1] + t[(i >> 1) + 1]);
  }
}
static void restrict_(Level *F, Level *C, const f32 *restrict rf, f32 *restrict bc) { /* bc = P^T rf */
  __builtin_memset(bc, 0, (u64)C->N * NC * 4);
  for (int c = 0; c < NC; c++) for (i32 k = 0; k <= F->nz; k++) for (i32 j = 0; j <= F->ny; j++) {
    i32 r = j + F->my * k, a = F->r0[r], b = F->r1[r]; if (a >= b) continue;
    i32 lo = a >> 1, hi = (b >> 1) + 1; f32 *restrict t = row1; for (i32 I = lo; I <= hi; I++) t[I] = 0; const f32 *restrict Y = rf + (u64)c * F->N + F->row[r];
    for (i32 i = (a + 1) & ~1; i < b; i += 2) t[i >> 1] += Y[i];
    for (i32 i = a | 1; i < b; i += 2) { f32 v = .5f * Y[i]; t[i >> 1] += v; t[(i >> 1) + 1] += v; }
    for (int s = 0; s < 4; s++) { i32 J = (j >> 1) + (s & 1), K = (k >> 1) + (s >> 1); if (((s & 1) && !(j & 1)) || ((s >> 1) && !(k & 1))) continue;
      f32 w = (j & 1 ? .5f : 1) * (k & 1 ? .5f : 1); i32 R = J + C->my * K; i32 p = MAX(lo, C->r0[R]), q = MIN(hi + 1, C->r1[R]); f32 *restrict X = bc + (u64)c * C->N + C->row[R]; for (i32 I = p; I < q; I++) X[I] += w * t[I]; }
  }
}
#endif
/* direct solve on the coarsest grid: banded Cholesky in double, nodes ordered along the longest side */
static void coarseFactor(Level *L) {
  i32 N = L->N, n = N * NC; cholMap = alloc((u64)N * 4); for (i32 i = 0; i < N; i++) cholMap[i] = -1; i32 q = 0;
  for (i32 i = 0; i <= L->nx; i++) for (i32 k = 0; k <= L->nz; k++) for (i32 j = 0; j <= L->ny; j++) { i32 r = j + L->my * k; if (i >= L->r0[r] && i < L->r1[r]) cholMap[L->row[r] + i] = q++; }
  i32 bw = 0;
  for (i32 k = 0; k < L->nz; k++) for (i32 j = 0; j < L->ny; j++) { i32 r = j + L->ny * k; if (L->c0[r] >= L->c1[r]) continue; ROWS(L, j, k); for (i32 i = L->c0[r]; i < L->c1[r]; i++) { i32 lo = 1 << 30, hi = -1, rr[4] = { ra, rb, rc, rd }; for (int s = 0; s < 8; s++) { i32 m = cholMap[rr[s >> 1] + i + (s & 1)]; lo = MIN(lo, m); hi = MAX(hi, m); } bw = MAX(bw, hi - lo); } }
  i32 W = (bw + 1) * NC; cholN = n; cholW = W; f64 *A = cholA = zalloc((u64)n * W * 8); /* A[i*W + (i-j)] lower band */
  for (i32 k = 0; k < L->nz; k++) for (i32 j = 0; j < L->ny; j++) { i32 r = j + L->ny * k; ROWS(L, j, k); i32 rr[4] = { ra, rb, rc, rd };
    for (i32 i = L->c0[r]; i < L->c1[r]; i++) {
      i32 c = r * L->nx + i; if (L->fill[c] <= 0) continue; i32 sl = L->slot[c]; i32 m = 8 * NC; f32 w = sl < 0 ? L->w[r * L->ws + i] * L->s : 1; const f32 *K = sl >= 0 ? L->mat + (u64)L->dm[sl] * m * m : K0; f32 kt[64];
      if (sl < 0 && NC == 1) { for (int a = 0; a < 64; a++) { f64 s = 0; for (int o = 0; o < 8; o++) s += FLAT(TO_[o])[a]; kt[a] = s; } K = kt; }
      for (int a = 0; a < m; a++) for (int b = 0; b < m; b++) { i32 I = cholMap[rr[(a & 7) >> 1] + i + (a & 1)] * NC + (a >> 3), J = cholMap[rr[(b & 7) >> 1] + i + (b & 1)] * NC + (b >> 3); if (I >= J) A[(u64)I * W + I - J] += (f64)w * K[a * m + b]; }
    } }
  f64 dm = 0; for (i32 i = 0; i < N; i++) for (int c = 0; c < NC; c++) { f64 *d = A + (u64)(cholMap[i] * NC + c) * W; *d += L->sig * L->mass[i]; if (*d > dm) dm = *d; }
  for (i32 j = 0; j < n; j++) { /* left-looking by rows */
    f64 *Aj = A + (u64)j * W; i32 lo = MAX(0, j - W + 1);
    for (i32 k = lo; k < j; k++) { f64 *Ak = A + (u64)k * W; i32 l0 = MAX(lo, k - W + 1); f64 s = Aj[j - k]; const f64 *p = Aj + (j - k), *q2 = Ak; f64 t = 0; for (i32 l = 1; l <= k - l0; l++) t += p[l] * q2[l]; Aj[j - k] = (s - t) * Ak[0]; }
    f64 s = Aj[0], o = s; for (i32 l = 1; l <= j - lo; l++) s -= Aj[l] * Aj[l];
    Aj[0] = s > 1e-9 * o && s > 1e-13 * dm ? 1 / sqd(s) : 0; /* stored inverted; a loose direction is simply left out */
  }
}
static void coarseSolve(Level *L, const f32 *b, f32 *x) {
  i32 n = cholN, W = cholW, N = L->N; f64 *y = alloc((u64)n * 8), *A = cholA;
  for (i32 i = 0; i < N; i++) for (int c = 0; c < NC; c++) y[cholMap[i] * NC + c] = b[(u64)c * N + i];
  for (i32 i = 0; i < n; i++) { f64 s = y[i], *Ai = A + (u64)i * W; i32 m = MIN(i, W - 1); for (i32 l = 1; l <= m; l++) s -= Ai[l] * y[i - l]; y[i] = s * Ai[0]; }
  for (i32 i = n - 1; i >= 0; i--) { f64 *Ai = A + (u64)i * W, s = y[i] * Ai[0]; y[i] = s; i32 m = MIN(i, W - 1); for (i32 l = 1; l <= m; l++) y[i - l] -= Ai[l] * s; }
  for (i32 i = 0; i < N; i++) for (int c = 0; c < NC; c++) x[(u64)c * N + i] = y[cholMap[i] * NC + c];
  top = HANDLE(y);
}
/* Chebyshev smoothing. zero: x starts at 0 and r = b on entry. Leaves r = b - A x up to date only if keep */
static void smooth(Level *L, f32 *restrict x, f32 *restrict r, int zero, int keep) {
  i32 n = L->N * NC; f32 *restrict d = L->d, *restrict t = L->t, *restrict D = L->dinv; f32 b = L->lam, a = b / spread, th = .5f * (a + b), de = .5f * (b - a), si = th / de, rho = 1 / si, q = 1 / th;
  if (zero) { LOOP(i, n) { d[i] = q * D[i] * r[i]; x[i] = d[i]; } LOOP_END } else { LOOP(i, n) { d[i] = q * D[i] * r[i]; x[i] += d[i]; } LOOP_END }
  for (i32 s = 1; s < deg; s++) { apply(L, d, t); f32 rn = 1 / (2 * si - rho), c1 = rn * rho, c2 = 2 * rn / de; LOOP(i, n) { r[i] -= t[i]; d[i] = c1 * d[i] + c2 * D[i] * r[i]; x[i] += d[i]; } LOOP_END rho = rn; }
  if (keep) { apply(L, d, t); LOOP(i, n) r[i] -= t[i]; LOOP_END }
}
static void vcycle(i32 l, const f32 *b, f32 *x) { /* x = M^-1 b */
  Level *L = LV + l; i32 n = L->N * NC;
  if (l == nlev - 1) { coarseSolve(L, b, x); return; }
  Level *C = L + 1; f32 *restrict r = L->r; LOOP(i, n) r[i] = b[i]; LOOP_END
  smooth(L, x, r, 1, 1);
  restrict_(L, C, r, C->b); vcycle(l + 1, C->b, C->x);
  f32 *restrict e = L->d, *restrict t = L->t; __builtin_memset(e, 0, (u64)n * 4); prolong(C, L, C->x, e); apply(L, e, t);
  LOOP(i, n) { x[i] += e[i]; r[i] -= t[i]; } LOOP_END
  smooth(L, x, r, 0, 0);
}

/* ================================================================ set-up ================================================================ */
i32 API(q_grid)(i32 nx, i32 ny, i32 nz, f32 ox, f32 oy, f32 oz, f32 hx, f32 hy, f32 hz, f32 nu, i32 nc) {
  gw.o[0] = ox; gw.o[1] = oy; gw.o[2] = oz; gw.h[0] = hx; gw.h[1] = hy; gw.h[2] = hz; setupElement(1, hy / hx, hz / hx, nu, nc);
  Level *L = LV; L->nx = nx; L->ny = ny; L->nz = nz; L->h = 1; L->s = 1; L->sig = 0; L->fill = alloc((u64)nx * ny * nz * 4); raster(L); number(L);
  nlev = 1; f64 a = 0; for (i32 i = 0; i < nx * ny * nz; i++) a += L->fill[i] > 0; return (i32)a;
}
/* uses a density per cell on top of the shape (for "Lighten"); call right after q_grid */
f32 *API(q_fill)(void) { return LV[0].fill; }
/* builds matrices on every level. shift > 0 adds that multiple of the mass (vibration of parts that nothing holds) */
i32 API(q_build)(f32 shift, i32 degree, i32 maxDirect) {
  deg = degree; Level *L = LV; i32 l = 0;
  for (;;) {
    L = LV + l; if (l > 0) { /* cut list already made by coarsen */ }
    buildCells(L); L->sig = shift; diagonals(L); invertDiag(L); u64 n = (u64)L->N * NC * 4 + 64;
    L->x = zalloc(n); L->b = zalloc(n);
    i32 bw = (L->ny + 1) * (L->nz + 1) * NC; if ((L->N * NC <= maxDirect && (f64)L->N * NC * bw * bw < 6e7) || l == 10 || (L->nx <= 1 && L->ny <= 1 && L->nz <= 1)) break;
    L->r = zalloc(n); L->d = zalloc(n); L->t = zalloc(n);
    Level *C = LV + l + 1; C->nx = (L->nx + 1) / 2; C->ny = (L->ny + 1) / 2; C->nz = (L->nz + 1) / 2; C->h = L->h * 2; C->s = NC == 3 || NC == 1 ? L->s * 2 : L->s; C->fill = alloc((u64)C->nx * C->ny * C->nz * 4); coarsen(L, C); number(C); l++;
  }
  nlev = l + 1; coarseFactor(LV + l);
  f32 g = NC == 3 ? 2.6f : 2.f; for (i32 k = nlev - 2; k >= 0; k--) { if (k == nlev - 2 || k == nlev - 3 || LV[k].N < 40000) { powerIter(LV + k, 10, g); g = LV[k].lam / 1.12f; } else LV[k].lam = LV[k + 1].lam * 1.06f; }
  return nlev;
}
i32 API(q_levels)(void) { return nlev; }
i32 API(q_info)(i32 l, i32 k) { Level *L = LV + l; i32 v[] = { L->nx, L->ny, L->nz, L->N, L->nd, L->nmat, (i32)(L->lam * 1000), L->ny + 1 }; return v[k]; }
u32 API(q_ptr)(i32 l, i32 k) { Level *L = LV + l; void *v[] = { L->x, L->b, L->mass, L->row, L->r0, L->r1, L->fill, L->dinv }; return HANDLE(v[k]); }
void API(q_tune)(i32 d, f32 s) { deg = d; spread = s; }

/* loads on the finest grid, passed down to the others. body force per volume (finest-cell units) g ; spin: w^2 rho about an axis ; returns the largest nodal value */
f32 API(q_load)(f32 gx, f32 gy, f32 gz, f32 spin, f32 cx, f32 cy, f32 cz, f32 ax, f32 ay, f32 az) {
  Level *L = LV; i32 N = L->N; f32 *b = L->b; __builtin_memset(b, 0, (u64)N * NC * 4); f32 q[3], S[8]; i32 ic[3]; f32 sc = 1 / (gw.h[0] * gw.h[0]);
  for (i32 s = 0; s < nsm; s++) {
    Bc *B = bcs + sm[s].bc; Samp *m = sm + s; f32 t[3] = { 0, 0, 0 };
    if (B->kind & 1) { f32 r[3] = { m->p[0] - B->wc[0], m->p[1] - B->wc[1], m->p[2] - B->wc[2] }; const f32 *w = B->w; t[0] = B->t0[0] + w[1] * r[2] - w[2] * r[1] - B->pn * m->n[0]; t[1] = B->t0[1] + w[2] * r[0] - w[0] * r[2] - B->pn * m->n[1]; t[2] = B->t0[2] + w[0] * r[1] - w[1] * r[0] - B->pn * m->n[2]; }
    if (B->kind & 2) for (int d = 0; d < 3; d++) t[d] += B->beta * B->ax[d] * B->g[d];
    i32 c = cellOf(L, m->p, m->n, q, ic); if (c < 0) continue; shp(q, S); ROWS(L, ic[1], ic[2]); i32 rr[4] = { ra, rb, rc, rd }; f32 a = m->a * sc;
    for (int e = 0; e < 8; e++) for (int d = 0; d < NC; d++) b[(u64)d * N + rr[e >> 1] + ic[0] + (e & 1)] += a * t[d] * S[e];
  }
  if (NC == 3 && (gx != 0 || gy != 0 || gz != 0 || spin != 0)) for (i32 k = 0; k <= L->nz; k++) for (i32 j = 0; j <= L->ny; j++) { i32 r = j + L->my * k; for (i32 i = L->r0[r]; i < L->r1[r]; i++) { i32 n = L->row[r] + i; f32 m = L->mass[n]; if (m <= 0) continue; f32 f[3] = { gx, gy, gz };
    if (spin != 0) { f32 p[3] = { gw.o[0] + i * gw.h[0] - cx, gw.o[1] + j * gw.h[1] - cy, gw.o[2] + k * gw.h[2] - cz }, al = p[0] * ax + p[1] * ay + p[2] * az; f[0] += spin * (p[0] - al * ax); f[1] += spin * (p[1] - al * ay); f[2] += spin * (p[2] - al * az); }
    for (int d = 0; d < 3; d++) b[(u64)d * N + n] += m * f[d]; } }
  if (NC == 1 && gx != 0) for (i32 i = 0; i < N; i++) b[i] += gx * L->mass[i];
  for (i32 l = 1; l < nlev; l++) restrict_(LV + l - 1, LV + l, LV[l - 1].b, LV[l].b);
  f32 mx = 0; for (i32 i = 0; i < N * NC; i++) if (absf(b[i]) > mx) mx = absf(b[i]); return mx;
}
/* free expansion: nodal forces of a temperature field T (per node of level 0, already times expansion) */
void API(q_expand)(const f32 *T) {
  Level *L = LV; i32 N = L->N, nx = L->nx; f32 *b = L->b; f32 k3 = (f32)(DM[0][0] + 2 * DM[0][1]);
  for (i32 k = 0; k < L->nz; k++) for (i32 j = 0; j < L->ny; j++) { i32 r = j + L->ny * k; ROWS(L, j, k); i32 rr[4] = { ra, rb, rc, rd };
    for (i32 i = L->c0[r]; i < L->c1[r]; i++) { i32 c = r * nx + i; if (L->fill[c] <= 0) continue; i32 sl = L->slot[c]; f32 t = 0; for (int s = 0; s < 8; s++) t += T[rr[s >> 1] + i + (s & 1)] * .125f; t *= k3;
      for (int o = 0; o < 8; o++) { f32 w = sl < 0 ? 1 : (L->doct[sl] >> (8 * o) & 255) / 255.f; if (w <= 0) continue; for (int s = 0; s < 8; s++) { i32 n = rr[s >> 1] + i + (s & 1); b[n] += t * w * BB[o][0][s]; b[(u64)N + n] += t * w * BB[o][1][8 + s]; b[2 * (u64)N + n] += t * w * BB[o][2][16 + s]; } } } }
  for (i32 l = 1; l < nlev; l++) restrict_(LV + l - 1, LV + l, LV[l - 1].b, LV[l].b);
}
void API(q_scaleLoad)(f32 s) { for (i32 l = 0; l < nlev; l++) { f32 *b = LV[l].b; i32 n = LV[l].N * NC; for (i32 i = 0; i < n; i++) b[i] *= s; } }

/* ================================================================ conjugate gradients ================================================================ */
static struct { i32 l, it; f32 *x, *r, *z, *p, *q; f64 rz, bz, res; } cg; static f64 hist[128];
/* start: 0 zero, 1 keep the values in x (from the coarser grid or an earlier answer) */
f64 API(q_cgStart)(i32 l, i32 warm) {
  Level *L = LV + l; i32 n = L->N * NC; u64 by = (u64)n * 4 + 64; cg.l = l; cg.it = 0;
  cg.x = alloc(by); cg.r = alloc(by); cg.z = alloc(by); cg.p = alloc(by); cg.q = alloc(by);
  if (l == nlev - 1) { coarseSolve(L, L->b, L->x); cg.res = 0; return 0; }
  __builtin_memcpy(cg.x, L->x, (u64)n * 4);
  vcycle(l, L->b, cg.z); cg.bz = dot(L->b, cg.z, n); if (!(cg.bz > 0)) cg.bz = 1e-30;
  if (warm) { /* an old answer is only worth keeping if it is closer than nothing */
    f32 *restrict x = cg.x, *restrict r = cg.r, *restrict q = cg.q, *restrict b = L->b; for (i32 i = 0; i < n; i++) if (L->dinv[i] == 0) x[i] = 0;
    apply(L, x, q); f64 xq = dot(x, q, n), xb = dot(x, b, n); f32 a = xq > 0 ? xb / xq : 0; /* best multiple first */
    for (i32 i = 0; i < n; i++) { x[i] *= a; r[i] = b[i] - a * q[i]; } vcycle(l, r, cg.p); f64 rz = dot(r, cg.p, n);
    if (rz < cg.bz) { cg.rz = rz; __builtin_memcpy(cg.z, cg.p, (u64)n * 4); cg.res = sqd(MAX(rz, 0) / cg.bz); return cg.res; }
  }
  __builtin_memset(cg.x, 0, (u64)n * 4); __builtin_memcpy(cg.r, L->b, (u64)n * 4); __builtin_memcpy(cg.p, cg.z, (u64)n * 4); cg.rz = cg.bz; cg.res = 1; return 1;
}
f64 API(q_cgRun)(i32 its, f64 tol) {
  Level *L = LV + cg.l; i32 n = L->N * NC; if (cg.l == nlev - 1) return 0; f32 *restrict x = cg.x, *restrict r = cg.r, *restrict z = cg.z, *restrict p = cg.p, *restrict q = cg.q;
  for (i32 it = 0; it < its && cg.res > tol; it++) {
    apply(L, p, q); f64 pq = dot(p, q, n); if (!(pq > 0)) return -1; f32 a = cg.rz / pq;
    LOOP(i, n) { x[i] += a * p[i]; r[i] -= a * q[i]; } LOOP_END
    vcycle(cg.l, r, z); f64 rz = dot(r, z, n); if (!(rz >= 0)) return -2; f32 be = rz / cg.rz; f64 zq = 0; (void)zq;
    LOOP(i, n) p[i] = z[i] + be * p[i]; LOOP_END
    cg.rz = rz; cg.res = sqd(rz / cg.bz); if (cg.it < 128) hist[cg.it] = cg.res; cg.it++;
  }
  return cg.res;
}
i32 API(q_cgIts)(void) { return cg.it; }
f64 API(q_cgHist)(i32 k) { return hist[k]; }
void API(q_cgEnd)(void) { Level *L = LV + cg.l; if (cg.l < nlev - 1) __builtin_memcpy(L->x, cg.x, (u64)L->N * NC * 4); top = HANDLE(cg.x); }
void API(q_up)(i32 l) { Level *C = LV + l, *F = LV + l - 1; __builtin_memset(F->x, 0, (u64)F->N * NC * 4); prolong(C, F, C->x, F->x); }
void API(q_scaleX)(f32 s) { f32 *x = LV[0].x; i32 n = LV[0].N * NC; for (i32 i = 0; i < n; i++) x[i] *= s; }
f64 API(q_work)(i32 l) { return dot(LV[l].b, LV[l].x, LV[l].N * NC); }
/* time one product on the finest grid, for the tests */
void API(q_bench)(i32 n) { for (i32 i = 0; i < n; i++) apply(LV, LV[0].x, LV[0].t); }
void API(q_benchV)(i32 n) { for (i32 i = 0; i < n; i++) vcycle(0, LV[0].b, LV[0].x); }

/* start values from an earlier answer on another grid (same indices scaled): nx.. old dims, u old values on the full node grid (nan where unknown) */
void API(q_warm)(i32 l, const f32 *u, i32 ox, i32 oy, i32 oz) {
  Level *L = LV + l; i32 N = L->N; f32 fx = (f32)ox / L->nx, fy = (f32)oy / L->ny, fz = (f32)oz / L->nz; i32 mx = ox + 1, my = oy + 1, mz = oz + 1; i32 M = mx * my * mz;
  for (i32 k = 0; k <= L->nz; k++) for (i32 j = 0; j <= L->ny; j++) { i32 r = j + L->my * k; for (i32 i = L->r0[r]; i < L->r1[r]; i++) for (int c = 0; c < NC; c++) L->x[(u64)c * N + L->row[r] + i] = gridAt(u + (u64)c * M, mx, my, mz, i * fx, j * fy, k * fz, 0); }
}
/* the answer on the full node grid, unknown nodes filled from their neighbours so it can be resampled */
void API(q_dump)(i32 l, const f32 *x, f32 *u) {
  Level *L = LV + l; i32 mx = L->nx + 1, my = L->my, mz = L->nz + 1, N = L->N, M = mx * my * mz; u8 *have = zalloc(M); __builtin_memset(u, 0, (u64)M * NC * 4);
  for (i32 k = 0; k < mz; k++) for (i32 j = 0; j < my; j++) { i32 r = j + my * k; for (i32 i = L->r0[r]; i < L->r1[r]; i++) { i32 n = L->row[r] + i, q = i + mx * r; if (L->dinv[n] <= 0) continue; have[q] = 1; for (int c = 0; c < NC; c++) u[(u64)c * M + q] = x[(u64)c * N + n]; } }
  for (int pass = 0; pass < 2; pass++) { u8 mark = 2 + pass; for (i32 k = 0; k < mz; k++) for (i32 j = 0; j < my; j++) for (i32 i = 0; i < mx; i++) { i32 q = i + mx * (j + my * k); if (have[q]) continue; i32 n = 0; f32 s[3] = { 0, 0, 0 };
    for (int d = 0; d < 6; d++) { i32 a = i + (d == 0) - (d == 1), b = j + (d == 2) - (d == 3), c = k + (d == 4) - (d == 5); if (a < 0 || b < 0 || c < 0 || a >= mx || b >= my || c >= mz) continue; i32 p = a + mx * (b + my * c); if (!have[p] || have[p] == mark) continue; n++; for (int e = 0; e < NC; e++) s[e] += u[(u64)e * M + p]; }
    if (n) { have[q] = mark; for (int e = 0; e < NC; e++) u[(u64)e * M + q] = s[e] / n; } } }
  top = HANDLE(have);
}

/* reaction of condition c: force and moment about the origin (finest-cell units) for solution x on level 0 */
void API(q_reaction)(i32 c, f64 *out) {
  Level *L = LV; i32 N = L->N; f32 q[3], S[8]; i32 ic[3]; for (int i = 0; i < 6; i++) out[i] = 0; f32 sc = 1 / (gw.h[0] * gw.h[0]); Bc *B = bcs + c;
  for (i32 s = 0; s < nsm; s++) { if (sm[s].bc != c) continue; if (cellOf(L, sm[s].p, sm[s].n, q, ic) < 0) continue; shp(q, S); ROWS(L, ic[1], ic[2]); i32 rr[4] = { ra, rb, rc, rd }; f64 u[3] = { 0, 0, 0 }, f[3] = { 0, 0, 0 };
    for (int d = 0; d < NC; d++) for (int e = 0; e < 8; e++) u[d] += S[e] * L->x[(u64)d * N + rr[e >> 1] + ic[0] + (e & 1)];
    f64 a = (f64)B->beta * sm[s].a * sc; if (B->kind & 2) for (int d = 0; d < 3; d++) f[d] += a * B->ax[d] * (B->g[d] - u[d]); if (B->kind & 4) { f64 un = u[0] * sm[s].n[0] + u[1] * sm[s].n[1] + u[2] * sm[s].n[2]; for (int d = 0; d < 3; d++) f[d] -= a * un * sm[s].n[d]; }
    f32 *p = sm[s].p; for (int d = 0; d < 3; d++) out[d] += f[d]; out[3] += p[1] * f[2] - p[2] * f[1]; out[4] += p[2] * f[0] - p[0] * f[2]; out[5] += p[0] * f[1] - p[1] * f[0]; }
}

/* ================================================================ stress at points ================================================================ */
/* stress of a cell as a linear function: centre value and change per half cell in x, y, z (6 each) */
static f32 *cs; static i32 *csSlot, csN, csCap;
static void cellStress(Level *L, const f32 *x, i32 c, f32 *out) {
  i32 nx = L->nx, i = c % nx, j = c / nx % L->ny, k = c / nx / L->ny, N = L->N; ROWS(L, j, k); i32 rr[4] = { ra, rb, rc, rd }; f32 u[24] __attribute__((aligned(16))), al[9], mean[54]; const f32 *A = AL0; f32 buf[216]; f32 off[6] = { 0, 0, 0, 0, 0, 0 };
  for (int d = 0; d < 3; d++) for (int s = 0; s < 8; s++) u[8 * d + s] = x[(u64)d * N + rr[s >> 1] + i + (s & 1)];
  level8(u); i32 sl = L->slot[c]; int cut = sl >= 0 && L->doct[sl] != ~0ull;
  if (cut) { f32 w[8]; for (int o = 0; o < 8; o++) w[o] = MAX((f32)(L->doct[sl] >> (8 * o) & 255) / 255.f, 1.5e-3f); condense(w, 0, buf, mean); A = buf; }
  for (int m = 0; m < 9; m++) { f32 s = 0; for (int e = 0; e < 24; e++) s += A[24 * m + e] * u[e]; al[m] = s; }
  if (cut) for (int e = 0; e < 6; e++) for (int m = 0; m < 9; m++) off[e] -= mean[9 * e + m] * al[m];
  f32 G[4][9]; /* gradient d u_c / d x_a : value and slopes */
  for (int d = 0; d < 3; d++) {
    f32 hm[8]; for (int p = 1; p < 8; p++) { f32 s = 0; for (int a = 0; a < 8; a++) s += (f32)HAD(p, a) * u[8 * d + a]; hm[p] = s * .125f; }
    for (int a = 0; a < 3; a++) { f32 f = 2 / (f32)H3[a]; int b = 1 << a; G[0][3 * d + a] = f * hm[b]; for (int e = 0; e < 3; e++) G[1 + e][3 * d + a] = e == a ? -2 * f * al[3 * d + a] : f * hm[b | 1 << e]; }
  }
  f32 la = (f32)DM[0][1], mu = (f32)DM[3][3], ih = 1 / L->h;
  for (int t = 0; t < 4; t++) { f32 *g = G[t], e[6] = { g[0], g[4], g[8], g[1] + g[3], g[5] + g[7], g[2] + g[6] }; if (!t) for (int q = 0; q < 6; q++) e[q] += off[q]; f32 tr = la * (e[0] + e[1] + e[2]), *o = out + 6 * t; for (int q = 0; q < 3; q++) o[q] = (tr + 2 * mu * e[q]) * ih; for (int q = 3; q < 6; q++) o[q] = mu * e[q] * ih; }
}
static f32 rad = .75f, depth = 1.05f;
void API(q_fitRadius)(f32 r, f32 d) { rad = r; depth = d; }
/* u (3 or 1 per point) and stress (6 per point) at world points P. nn/VN: up to three surface normals where the load is known; trac: 3 values per normal, NaN-free ; flag 0 = leave the fit alone
   x = values to use (0 = the level's own) */
void API(q_sample)(i32 l, const f32 *x, const f32 *P, i32 np, const u8 *nn, const f32 *VN, const f32 *trac, f32 *U, f32 *S) {
  Level *L = LV + l; if (!x) x = L->x; i32 N = L->N, nx = L->nx, ny = L->ny, nz = L->nz, nc = nx * ny * nz; u32 mk = top; f32 h[3] = { gw.h[0] * L->h, gw.h[1] * L->h, gw.h[2] * L->h };
  if (S) { csSlot = alloc((u64)nc * 4); for (i32 i = 0; i < nc; i++) csSlot[i] = -1; csN = 0; cs = alloc(0); csCap = 0; }
  static const f32 zero3[3] = { 0, 0, 0 };
#ifdef CW_NATIVE
  if (S) fitCells(L, x, P, np, VN);
#endif
  POINTS(ip, np) {
    const f32 *pw = P + 3 * ip; f32 q[3], sh[8]; i32 ic[3]; const f32 *n0 = VN ? VN + 9 * ip : zero3;
    i32 c = cellOf(L, pw, n0, q, ic);
    if (c < 0) { for (int d = 0; d < NC; d++) if (U) U[NC * ip + d] = 0; if (S) for (int d = 0; d < 6; d++) S[6 * ip + d] = 0; continue; }
    if (U) { shp(q, sh); ROWS(L, ic[1], ic[2]); i32 rr[4] = { ra, rb, rc, rd }; for (int d = 0; d < NC; d++) { f32 s = 0; for (int e = 0; e < 8; e++) s += sh[e] * x[(u64)d * N + rr[e >> 1] + ic[0] + (e & 1)]; U[NC * ip + d] = s; } }
    if (!S) continue;
    f64 A[4][4] = { { 0 } }, R[4][6] = { { 0 } }; f32 g[3]; for (int d = 0; d < 3; d++) g[d] = (pw[d] - gw.o[d]) / h[d];
    /* reach further into the material than along the surface, so every fit sees at least two layers of cells */
    f32 wt = .25f / (rad * rad), wn = .25f / (depth * depth), nq[3] = { n0[0], n0[1], n0[2] };
    for (i32 dk = -2; dk <= 2; dk++) for (i32 dj = -2; dj <= 2; dj++) for (i32 di = -2; di <= 2; di++) {
      i32 a = ic[0] + di, b = ic[1] + dj, e = ic[2] + dk; if (a < 0 || b < 0 || e < 0 || a >= nx || b >= ny || e >= nz) continue;
      f32 y[3] = { a + .5f - g[0], b + .5f - g[1], e + .5f - g[2] }, yn = DOT(y, nq), r2 = (DOT(y, y) - yn * yn) * wt + yn * yn * wn; if (r2 > 1) continue;
      i32 cc = a + nx * (b + ny * e); f32 f = L->fill[cc]; if (f < .12f) continue;
      i32 sl = csSlot[cc]; CELL_FIT(sl, cc)
      const f32 *s = cs + 24 * sl; f32 t = 1 - r2, w = t * t * t * f; i32 own = L->slot[cc]; u64 o = own < 0 ? ~0ull : L->doct[own];
      if (o == ~0ull) { /* whole cell: its eight octant centres added up in closed form */
        f64 v[4] = { 1, y[0], y[1], y[2] }; for (int i = 0; i < 4; i++) { for (int j2 = 0; j2 <= i; j2++) A[i][j2] += w * (v[i] * v[j2] + (i && i == j2 ? .0625 : 0)); for (int k = 0; k < 6; k++) R[i][k] += w * (v[i] * s[k] + (i ? .125 * s[6 * i + k] : 0)); }
      } else for (int p = 0; p < 8; p++) { f32 wo = (o >> (8 * p) & 255) / 255.f; if (wo < .02f) continue; wo *= w * .125f / f; f64 v[4] = { 1, y[0] + (p & 1 ? .25f : -.25f), y[1] + (p & 2 ? .25f : -.25f), y[2] + (p & 4 ? .25f : -.25f) };
        for (int k = 0; k < 6; k++) { f64 z = s[k] + .5f * ((p & 1 ? s[6 + k] : -s[6 + k]) + (p & 2 ? s[12 + k] : -s[12 + k]) + (p & 4 ? s[18 + k] : -s[18 + k])); for (int i = 0; i < 4; i++) R[i][k] += wo * v[i] * z; }
        for (int i = 0; i < 4; i++) for (int j2 = 0; j2 <= i; j2++) A[i][j2] += wo * v[i] * v[j2]; }
    }
    /* value at the point = constant term. Eliminate the slopes from the last row up */
    f64 rg = 2e-4 * A[0][0]; for (int i = 1; i < 4; i++) A[i][i] += rg;
    for (int i = 3; i > 0; i--) for (int j2 = 0; j2 < i; j2++) { f64 f = A[i][j2] / A[i][i]; for (int k = 0; k <= j2; k++) A[j2][k] -= f * A[i][k]; for (int k = 0; k < 6; k++) R[j2][k] -= f * R[i][k]; }
    f32 *o = S + 6 * ip; f64 ia = A[0][0] > 0 ? 1 / A[0][0] : 0; for (int k = 0; k < 6; k++) o[k] = R[0][k] * ia;
    /* the part of the stress that acts on a free or loaded surface is known exactly */
    if (nn) for (int m = 0; m < nn[ip]; m++) { const f32 *n = VN + 9 * ip + 3 * m, *tr = trac ? trac + 9 * ip + 3 * m : zero3; f32 e[3] = { tr[0] - (o[0] * n[0] + o[3] * n[1] + o[5] * n[2]), tr[1] - (o[3] * n[0] + o[1] * n[1] + o[4] * n[2]), tr[2] - (o[5] * n[0] + o[4] * n[1] + o[2] * n[2]) }, en = DOT(e, n);
      o[0] += 2 * e[0] * n[0] - en * n[0] * n[0]; o[1] += 2 * e[1] * n[1] - en * n[1] * n[1]; o[2] += 2 * e[2] * n[2] - en * n[2] * n[2];
      o[3] += e[0] * n[1] + e[1] * n[0] - en * n[0] * n[1]; o[4] += e[1] * n[2] + e[2] * n[1] - en * n[1] * n[2]; o[5] += e[0] * n[2] + e[2] * n[0] - en * n[0] * n[2]; }
  }
  POINTS_END
  top = mk;
}
/* heat flow density at points: -grad T (k = 1), from the cell centres nearby */
void API(q_flux)(i32 l, const f32 *P, i32 np, f32 *Q) {
  Level *L = LV + l; f32 q[3]; i32 ic[3]; static const f32 z[3] = { 0, 0, 0 }; i32 nx = L->nx;
  for (i32 ip = 0; ip < np; ip++) { f64 s[4] = { 0, 0, 0, 0 }; if (cellOf(L, P + 3 * ip, z, q, ic) >= 0) for (int dk = -1; dk < 2; dk++) for (int dj = -1; dj < 2; dj++) for (int di = -1; di < 2; di++) { i32 a = ic[0] + di, b = ic[1] + dj, e = ic[2] + dk; if (a < 0 || b < 0 || e < 0 || a >= nx || b >= L->ny || e >= L->nz) continue; f32 f = L->fill[a + nx * (b + L->ny * e)]; if (f < .2f) continue; f32 y[3] = { di + .5f - q[0], dj + .5f - q[1], dk + .5f - q[2] }; f *= 1 / (.3f + DOT(y, y)); ROWS(L, b, e); i32 rr[4] = { ra, rb, rc, rd }; f32 u[8]; for (int t = 0; t < 8; t++) u[t] = L->x[rr[t >> 1] + a + (t & 1)]; for (int d = 0; d < 3; d++) { f32 g = 0; for (int t = 0; t < 8; t++) g += t >> d & 1 ? u[t] : -u[t]; s[d] -= f * g * .25f / ((f32)H3[d] * L->h); } s[3] += f; }
    for (int d = 0; d < 3; d++) Q[3 * ip + d] = s[3] > 0 ? s[d] / s[3] : 0; }
}
/* per cell energy density (for "Lighten"): u^T K0 u / 2 per full cell, level 0 */
void API(q_energy)(f32 *out) {
  Level *L = LV; i32 N = L->N, nx = L->nx; f32 u[24] __attribute__((aligned(16))), v[24] __attribute__((aligned(16)));
  for (i32 k = 0; k < L->nz; k++) for (i32 j = 0; j < L->ny; j++) { i32 r = j + L->ny * k; ROWS(L, j, k); i32 rr[4] = { ra, rb, rc, rd }; for (i32 i = 0; i < nx; i++) { f32 *o = out + r * nx + i; *o = 0; if (L->fill[r * nx + i] <= 0) continue; for (int d = 0; d < 3; d++) for (int s = 0; s < 8; s++) u[8 * d + s] = L->x[(u64)d * N + rr[s >> 1] + i + (s & 1)]; dense24(K0, u, v); f32 s = 0; for (int e = 0; e < 24; e++) s += u[e] * v[e]; *o = .5f * s; } }
}
/* parts of the grid that hang together, on level l. tag per cell, returns the number of pieces */
i32 API(q_pieces)(i32 l, i32 *tag) {
  Level *L = LV + l; i32 nx = L->nx, ny = L->ny, nz = L->nz, n = nx * ny * nz, np = 0; i32 *st = alloc((u64)n * 4 + 64); for (i32 i = 0; i < n; i++) tag[i] = -1;
  for (i32 i = 0; i < n; i++) { if (tag[i] >= 0 || L->fill[i] <= .02f) continue; i32 sp = 0; st[sp++] = i; tag[i] = np; while (sp) { i32 c = st[--sp], a = c % nx, b = c / nx % ny, e = c / nx / ny; for (int d = 0; d < 6; d++) { i32 x = a + (d == 0) - (d == 1), y = b + (d == 2) - (d == 3), z = e + (d == 4) - (d == 5); if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue; i32 q = x + nx * (y + ny * z); if (tag[q] < 0 && L->fill[q] > .02f) { tag[q] = np; st[sp++] = q; } } } np++; }
  top = HANDLE(st); return np;
}
i32 API(q_cellAt)(i32 l, const f32 *p, const f32 *n) { f32 q[3]; i32 ic[3]; return cellOf(LV + l, p, n, q, ic); }
i32 API(q_sampleCell)(i32 l, i32 s) { f32 q[3]; i32 ic[3]; return cellOf(LV + l, sm[s].p, sm[s].n, q, ic); }
i32 API(q_sampleBc)(i32 s) { return sm[s].bc; }

/* ================================================================ vibration: block search for the lowest modes (LOBPCG) ================================================================ */
/* solves K x = lam M x on level l, with the shift already in the operator. Basis [X W P], small problems by Jacobi */
enum { MB = 16 };
static struct { i32 l, m, hasP, it; f32 *S, *A; f64 lam[MB], rn[MB]; } ev;
static void jacobi(f64 *A, f64 *V, i32 n) {
  for (i32 i = 0; i < n; i++) for (i32 j = 0; j < n; j++) V[i * n + j] = i == j;
  for (int s = 0; s < 30; s++) { f64 off = 0, dg = 0; for (i32 i = 0; i < n; i++) { dg += A[i * n + i] * A[i * n + i]; for (i32 j = 0; j < i; j++) off += A[i * n + j] * A[i * n + j]; } if (off < 1e-26 * dg) break;
    for (i32 p = 0; p < n - 1; p++) for (i32 q = p + 1; q < n; q++) { f64 a = A[p * n + q]; if (absd(a) < 1e-300 || a * a < 1e-34 * absd(A[p * n + p] * A[q * n + q])) continue; f64 th = (A[q * n + q] - A[p * n + p]) / (2 * a), t = (th >= 0 ? 1 : -1) / (absd(th) + sqd(th * th + 1)), c = 1 / sqd(t * t + 1), z = t * c;
      for (i32 k = 0; k < n; k++) { f64 x = A[k * n + p], y = A[k * n + q]; A[k * n + p] = c * x - z * y; A[k * n + q] = z * x + c * y; } for (i32 k = 0; k < n; k++) { f64 x = A[p * n + k], y = A[q * n + k]; A[p * n + k] = c * x - z * y; A[q * n + k] = z * x + c * y; } for (i32 k = 0; k < n; k++) { f64 x = V[k * n + p], y = V[k * n + q]; V[k * n + p] = c * x - z * y; V[k * n + q] = z * x + c * y; } } }
}
#ifndef CW_NATIVE
/* S_a^T [M] B_b for blocks of columns, in chunks that fit the cache */
static void gram(Level *L, const f32 *A, i32 na, const f32 *B, i32 nb, int mass, int sym, f64 *G, i32 ld) {
  enum { Q = 256 }; i32 N = L->N; u64 st = (u64)N * NC + 16; f32 t[Q];
  for (i32 i = 0; i < na; i++) for (i32 j = 0; j < nb; j++) G[i * ld + j] = 0;
  for (int c = 0; c < NC; c++) for (i32 o = 0; o < N; o += Q) { i32 e = MIN(Q, N - o); u64 at = (u64)c * N + o; const f32 *restrict m = L->mass + o;
    for (i32 i = 0; i < na; i++) { const f32 *restrict p = A + i * st + at; const f32 *q = p; if (mass) { for (i32 k = 0; k < e; k++) t[k] = p[k] * m[k]; q = t; }
      for (i32 j = sym ? i : 0; j < nb; j++) { const f32 *restrict r = B + j * st + at; f32 s = 0; for (i32 k = 0; k < e; k++) s += q[k] * r[k]; G[i * ld + j] += s; } } }
  if (sym) for (i32 i = 0; i < na; i++) for (i32 j = 0; j < i; j++) G[i * ld + j] = G[j * ld + i];
}
#endif
f32 *API(q_evStart)(i32 l, i32 m) { Level *L = LV + l; u64 n = (u64)L->N * NC + 16; ev.l = l; ev.m = m; ev.hasP = 0; ev.it = 0; ev.S = zalloc(n * 4 * 3 * m); ev.A = zalloc(n * 4 * 3 * m); return ev.S; }
void API(q_evSeed)(i32 mode, i32 from) { /* start vectors: 0 smooth polynomials, 1 = keep what is there */
  Level *L = LV + ev.l; i32 N = L->N; (void)from; if (mode) return; u32 rs = 7;
  for (i32 v = 0; v < ev.m; v++) { f32 *x = ev.S + (u64)v * (N * NC + 16); for (i32 k = 0; k <= L->nz; k++) for (i32 j = 0; j <= L->ny; j++) { i32 r = j + L->my * k; for (i32 i = L->r0[r]; i < L->r1[r]; i++) { f32 X = 2.f * i / L->nx - 1, Y = 2.f * j / L->ny - 1, Z = 2.f * k / L->nz - 1; i32 n = L->row[r] + i; if (L->dinv[n] <= 0) continue;
    f32 f[8] = { 1, X, X * X, Y, Z, X * Y, X * Z, X * X * X }; for (int c = 0; c < 3; c++) { rs = rs * 1664525u + 1013904223u; f32 rnd = (f32)(i32)rs * 4.6566e-10f; i32 pc = v % 3, pf = v / 3; x[(u64)c * N + n] = (c == pc ? f[pf & 7] : 0) + .02f * rnd; } } } }
}
#ifndef CW_NATIVE
static void combine(f32 *base, u64 st, i32 n, i32 ns, i32 nout, const f64 *C /* ns x nout */) { /* columns base[..ns] -> first nout columns, chunk by chunk */
  enum { Q = 256 }; static f32 tmp[3 * MB][Q];
  for (i32 a = 0; a < n; a += Q) { i32 e = MIN(Q, n - a);
    for (i32 o = 0; o < nout; o++) { f32 *restrict t = tmp[o]; for (i32 i = 0; i < e; i++) t[i] = 0; for (i32 s = 0; s < ns; s++) { f32 c = C[s * nout + o]; if (c == 0) continue; const f32 *restrict p = base + s * st + a; for (i32 i = 0; i < e; i++) t[i] += c * p[i]; } }
    for (i32 o = 0; o < nout; o++) { f32 *restrict p = base + o * st + a; const f32 *restrict t = tmp[o]; for (i32 i = 0; i < e; i++) p[i] = t[i]; } }
}
#endif
/* Y -= X (X^T M Y), then columns to unit length */
static void clean(Level *L, i32 m, i32 k) {
  i32 n = L->N * NC; u64 st = n + 16; f32 *Y = ev.S + m * st; u32 mk = top; f64 *G = alloc((u64)m * k * 8); gram(L, ev.S, m, Y, k, 1, 0, G, k);
  PIECES(a, 0, n, 256) { i32 e = MIN(256, n - a); for (i32 j = 0; j < k; j++) { f32 *restrict y = Y + j * st + a; for (i32 i = 0; i < m; i++) { f32 c = G[i * k + j]; const f32 *restrict x = ev.S + i * st + a; for (i32 q = 0; q < e; q++) y[q] -= c * x[q]; } } } PIECES_END
  for (i32 j = 0; j < k; j++) { f64 g; gram(L, Y + j * st, 1, Y + j * st, 1, 1, 0, &g, 1); f32 c = g > 0 ? 1 / sqd(g) : 0; f32 *restrict y = Y + j * st; for (i32 i = 0; i < n; i++) y[i] *= c; }
  top = mk;
}
/* turns the k columns after X into an orthonormal set, dropping directions that repeat others. returns how many are left */
static i32 orthonormal(Level *L, i32 m, i32 k) {
  i32 n = L->N * NC; u64 st = n + 16; u32 mk = top; f64 *G = alloc((u64)k * k * 8), *V = alloc((u64)k * k * 8), *T = alloc((u64)k * k * 8); f32 *Y = ev.S + m * st;
  gram(L, Y, k, Y, k, 1, 1, G, k); jacobi(G, V, k); f64 gm = 0; for (i32 i = 0; i < k; i++) gm = MAX(gm, G[i * k + i]); i32 r = 0, keep[3 * MB]; for (i32 i = 0; i < k; i++) if (G[i * k + i] > 1e-5 * gm) keep[r++] = i;
  for (i32 j = 0; j < r; j++) { f64 s = 1 / sqd(G[keep[j] * k + keep[j]]); for (i32 i = 0; i < k; i++) T[i * r + j] = V[i * k + keep[j]] * s; }
  combine(Y, st, n, k, r, T); top = mk; return r;
}
/* Rayleigh-Ritz over the first ns columns: the new X is the best m combinations, the new P their part outside the old X */
static void ritz(Level *L, i32 ns) {
  i32 m = ev.m, n = L->N * NC; u64 st = n + 16; u32 mk = top; u64 sz = (u64)ns * ns * 8; f64 *G = alloc(sz), *K = alloc(sz), *V = alloc(sz), *T = alloc(sz), *U = alloc(sz), *Kr = alloc(sz), *Vr = alloc(sz);
  gram(L, ev.S, ns, ev.S, ns, 1, 1, G, ns); gram(L, ev.S, ns, ev.A, ns, 0, 1, K, ns);
  f64 *sc = alloc(ns * 8); for (i32 i = 0; i < ns; i++) sc[i] = G[i * ns + i] > 0 ? 1 / sqd(G[i * ns + i]) : 0;
  for (i32 i = 0; i < ns; i++) for (i32 j = 0; j < ns; j++) { G[i * ns + j] *= sc[i] * sc[j]; K[i * ns + j] *= sc[i] * sc[j]; }
  jacobi(G, V, ns); i32 k = 0, keep[3 * MB]; f64 gm = 0; for (i32 i = 0; i < ns; i++) gm = MAX(gm, G[i * ns + i]); for (i32 i = 0; i < ns; i++) if (G[i * ns + i] > 1e-5 * gm) keep[k++] = i;
  for (i32 j = 0; j < k; j++) { f64 s = 1 / sqd(G[keep[j] * ns + keep[j]]); for (i32 r = 0; r < ns; r++) T[r * ns + j] = V[r * ns + keep[j]] * s; }
  for (i32 i = 0; i < ns; i++) for (i32 j = 0; j < k; j++) { f64 s = 0; for (i32 r = 0; r < ns; r++) s += K[i * ns + r] * T[r * ns + j]; U[i * ns + j] = s; }
  for (i32 i = 0; i < k; i++) for (i32 j = 0; j < k; j++) { f64 s = 0; for (i32 r = 0; r < ns; r++) s += T[r * ns + i] * U[r * ns + j]; Kr[i * k + j] = s; }
  for (i32 i = 0; i < k; i++) for (i32 j = 0; j < i; j++) Kr[i * k + j] = Kr[j * k + i] = .5 * (Kr[i * k + j] + Kr[j * k + i]);
  jacobi(Kr, Vr, k); i32 nout = ns > m ? 2 * m : m; f64 *C = alloc((u64)ns * nout * 8); u8 used[3 * MB]; for (i32 i = 0; i < k; i++) used[i] = 0;
  for (i32 o = 0; o < m; o++) { i32 b = -1; for (i32 i = 0; i < k; i++) if (!used[i] && (b < 0 || Kr[i * k + i] < Kr[b * k + b])) b = i; if (b < 0) b = 0; used[b] = 1; ev.lam[o] = Kr[b * k + b];
    for (i32 r = 0; r < ns; r++) { f64 s = 0; for (i32 j = 0; j < k; j++) s += T[r * ns + j] * Vr[j * k + b]; s *= sc[r]; C[r * nout + o] = s; if (nout > m) C[r * nout + m + o] = r < m ? 0 : s; } }
  combine(ev.S, st, n, ns, nout, C); combine(ev.A, st, n, ns, nout, C); top = mk;
}
/* runs its iterations; returns the largest relative residual among the first `want` modes */
f64 API(q_evRun)(i32 its, i32 want, f64 tol) {
  Level *L = LV + ev.l; i32 n = L->N * NC, N = L->N, m = ev.m; u64 st = n + 16; f64 worst = 1;
  if (ev.it == 0) { for (i32 v = 0; v < m; v++) apply(L, ev.S + v * st, ev.A + v * st); ritz(L, m); }
  for (i32 it = 0; it < its; it++) {
    worst = 0; i32 k = m;
    if (ev.hasP) { __builtin_memcpy(ev.S + 2 * m * st, ev.S + m * st, m * st * 4); k = 2 * m; }
    for (i32 v = 0; v < m; v++) { f32 *restrict x = ev.S + v * st, *restrict ax = ev.A + v * st, *w = ev.S + (m + v) * st; f32 la = ev.lam[v];
      for (int c = 0; c < NC; c++) { f32 *restrict W = L->b, *restrict M = L->mass; LOOP(i, N) W[(u64)c * N + i] = ax[(u64)c * N + i] - la * M[i] * x[(u64)c * N + i]; LOOP_END }
      vcycle(ev.l, L->b, w); f64 rz = dot(L->b, w, n); ev.rn[v] = sqd(MAX(rz, 0) / MAX(ev.lam[v], 1e-30)); if (v < want && ev.rn[v] > worst) worst = ev.rn[v]; }
    if (worst < tol) { ev.hasP = 0; break; }
    clean(L, m, k); k = orthonormal(L, m, k); clean(L, m, k);
    for (i32 v = 0; v < k; v++) apply(L, ev.S + (m + v) * st, ev.A + (m + v) * st);
    ritz(L, m + k); ev.hasP = 1; ev.it++; if (ev.it % 6 == 0) for (i32 v = 0; v < m; v++) apply(L, ev.S + v * st, ev.A + v * st);
  }
  return worst;
}
f64 API(q_evLam)(i32 k) { return ev.lam[k]; }
i32 API(q_evIts)(void) { return ev.it; }
u32 API(q_evVec)(i32 k) { return HANDLE(ev.S + (u64)k * (LV[ev.l].N * NC + 16)); }
/* carries the modes found on level l to the vectors of a new block on level l-1. src = pointer returned by q_evVec(0) before restarting */
void API(q_evUp)(i32 l, const f32 *src, i32 m) { Level *C = LV + l, *F = LV + l - 1; for (i32 v = 0; v < m; v++) prolong(C, F, src + (u64)v * (C->N * NC + 16), ev.S + (u64)v * (F->N * NC + 16)); for (i32 v = 0; v < m; v++) { f32 *x = ev.S + (u64)v * (F->N * NC + 16); for (i32 i = 0; i < F->N * NC; i++) if (F->dinv[i] <= 0) x[i] = 0; } }
