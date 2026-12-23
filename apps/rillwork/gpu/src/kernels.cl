/* Millrace: linear solves on the graphics card. OpenCL C 1.2, no extensions required.

   Numbers. A row is kept as its off-diagonal entries a_ij and its row sum s_i = d_i + sum a_ij, both single precision, and products are formed from
   differences:  (A x)_i = s_i x_i + sum a_ij (x_j - x_i).  Nothing cancels in that form, so single precision is enough even where cells are a
   thousand times longer than they are high. Solutions (type ext) carry about 48 bits or more: double where the device has it, otherwise a pair
   of floats whose sum is the value. Right-hand sides and residuals are plain floats.

   Storage. All levels of the multigrid hierarchy share the same buffers. Rows are numbered through all levels; every level starts on a multiple of
   32, so row i is always lane i % 32 of slice i / 32. Entry k of a row sits at sp[slice] + lane + 32 k. Unused places hold a zero that refers to
   the row itself. The rows of one aggregate are neighbours: coarse row I owns the fine rows cp[I] .. cp[I+1]-1.

   Smoother. A work-group owns as many consecutive rows as it has work-items. It forms their residual once and then sweeps over its own block several
   times in local memory: cards have far more arithmetic than memory bandwidth, so the extra sweeps are nearly free and do the work of many plain ones. */
#pragma OPENCL FP_CONTRACT OFF
/* a * b + c. Not mad(): the standard leaves its result open, and one compiler was found to return something else for mad(-s, z, r) */
#ifdef FP_FAST_FMAF
#define MADD(a, b, c) fma((a), (b), (c))
#else
#define MADD(a, b, c) ((a) * (b) + (c))
#endif

#ifdef FP64
#pragma OPENCL EXTENSION cl_khr_fp64 : enable
typedef double ext;
static ext ext_of(float a) { return (ext)a; }
static float ext_float(ext a) { return (float)a; }
static float ext_diff(ext a, ext b) { return (float)(a - b); }
static ext ext_addf(ext a, float b) { return a + (ext)b; }
static ext ext_add(ext a, ext b) { return a + b; }
static ext ext_mulf(ext a, float b) { return a * (ext)b; }
#ifdef GAS
static ext ext_divf(ext a, float b) { return a / (ext)b; }
#endif
#else
typedef float2 ext; /* x + y, |y| at most half a unit in the last place of x */
static ext ext_quick(float a, float b) { const float s = a + b; return (ext)(s, b - (s - a)); }
static ext ext_two(float a, float b) { const float s = a + b, t = s - a; return (ext)(s, (a - (s - t)) + (b - t)); }
static ext ext_of(float a) { return (ext)(a, 0.0f); }
static float ext_float(ext a) { return a.x; }
static float ext_diff(ext a, ext b) { return (a.x - b.x) + (a.y - b.y); }
static ext ext_addf(ext a, float b) { const ext s = ext_two(a.x, b); return ext_quick(s.x, s.y + a.y); }
static ext ext_add(ext a, ext b) { const ext s = ext_two(a.x, b.x); return ext_quick(s.x, s.y + (a.y + b.y)); }
static ext ext_mulf(ext a, float b) { const float p = a.x * b; return ext_quick(p, fma(a.x, b, -p) + a.y * b); }
#ifdef GAS
static ext ext_divf(ext a, float b) { const float q = a.x / b; return ext_quick(q, (fma(-q, b, a.x) + a.y) / b); }
#endif
#endif


#define INNER 8       /* sweeps inside a block for one read of its residual */
#define INSIDE 0.8f   /* damping of those sweeps */
#define BETWEEN 0.8f  /* damping between blocks */

/* places in the small buffer of scalars */
#define S_ONE 0u /* always 1 */
#define S_RZ 1u
#define S_ALPHA 2u
#define S_BETA 3u
#define S_RR 4u
#define S_PQ 5u
#define S_BAD 6u
#define S_LEVEL 16u /* 4 per level: weight or first step, its divisor, then the two factors of the combined correction */
#define S_GCR 96u   /* factors of the kept directions, then their squares */

/* sum over the work-group; the answer is valid in work-item 0 only */
static float4 group_sum(float4 v, local float4 *t) {
  const uint l = (uint)get_local_id(0), n = (uint)get_local_size(0), m = 16u;
  t[l] = v;
  barrier(CLK_LOCAL_MEM_FENCE);
  float4 s = (float4)(0.0f);
  if (l < m) {
    for (uint k = l; k < n; k += m) s += t[k];
  }
  barrier(CLK_LOCAL_MEM_FENCE);
  if (l < m) t[l] = s;
  barrier(CLK_LOCAL_MEM_FENCE);
  s = (float4)(0.0f);
  if (l == 0u) {
    for (uint k = 0u; k < min(m, n); k++) s += t[k];
  }
  barrier(CLK_LOCAL_MEM_FENCE); /* t may be written again right after this */
  return s;
}

/* ---------- values of all levels from the uploaded matrix ---------- */
kernel void k_fill(global const int *map, global const float *in, global float *val, const uint n) {
  const uint p = (uint)get_global_id(0);
  if (p >= n) return;
  const int m = map[p];
  val[p] = m < 0 ? 0.0f : in[m];
}
/* entry p of a coarse level is the sum of the fine entries listed for it */
kernel void k_coarse(global const int *gp, global const int *gi, global float *val, const uint p0, const uint n, const uint base) {
  uint p = (uint)get_global_id(0);
  if (p >= n) return;
  p += p0;
  float t = 0.0f;
  for (int q = gp[p - base]; q < gp[p - base + 1u]; q++) t += val[gi[q]];
  val[p] = t;
}
/* row sums of a coarse level add up; the diagonal follows from them without cancellation. fine = 1: level 0, sums come from the upload */
kernel void k_diag(global const int *sp, global const float *val, global float *s, global float *di, global const int *cp, global const int *perm,
                   global const float *in, const uint r0, const uint n, const uint fine) {
  const uint g = (uint)get_global_id(0);
  if (g >= n) return;
  const int i = (int)(g + r0), e = sp[(i >> 5) + 1];
  float t = 0.0f, a = 0.0f, b = 0.0f;
  if (fine) t = in[perm[g]];
  else {
    for (int k = cp[i]; k < cp[i + 1]; k++) t += s[k];
  }
  for (int o = sp[i >> 5] + (i & 31); o < e; o += 32) {
    a -= val[o];
    b += fabs(val[o]);
  }
  a = fmax(t + a, b);
  s[i] = t;
  di[i] = a > 0.0f ? 1.0f / a : 0.0f;
}


#ifdef NV /* ---------- NV systems with the same diagonally strong matrix, by block sweeps alone ---------- */
#if NV == 1
typedef float vec;
#define WIDEN(v) (float4)((v), 0.0f, 0.0f, 0.0f)
#elif NV == 2
typedef float2 vec;
#define WIDEN(v) (float4)((v), 0.0f, 0.0f)
#else
typedef float4 vec;
#define WIDEN(v) (v)
#endif
/* in: nc right-hand sides one after the other, each multiplied by its own scale */
kernel void v_begin(global const int *perm, global const float *in, global vec *b, global vec *x, const uint n, const uint nc, const float4 scale) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const uint j = (uint)perm[i];
  float4 r = (float4)(0.0f);
  r.x = in[j];
  if (nc > 1u) r.y = in[n + j];
  if (nc > 2u) r.z = in[2u * n + j];
  r *= scale;
#if NV == 1
  b[i] = r.x;
#elif NV == 2
  b[i] = r.xy;
#else
  b[i] = r;
#endif
  x[i] = (vec)(0.0f);
}
/* one block sweep from x to y; part: squares of the residual of x */
kernel void v_sweep(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *di,
                    global const vec *b, global const vec *x, global vec *y, global float4 *part, local vec *u, local float4 *t, const uint n) {
  const uint l = (uint)get_local_id(0), ls = (uint)get_local_size(0);
  const int base = (int)((uint)get_group_id(0) * ls), i = base + (int)l;
  const int on = get_global_id(0) < n;
  vec r = (vec)(0.0f), xi = (vec)(0.0f);
  float si = 0.0f, d = 0.0f;
  int o0 = 0, o1 = 0;
  if (on) {
    xi = x[i];
    o0 = sp[i >> 5] + (i & 31);
    o1 = sp[(i >> 5) + 1];
    si = s[i];
    d = di[i];
    r = b[i] - si * xi;
    for (int o = o0; o < o1; o += 32) r -= val[o] * (x[col[o]] - xi);
  }
  vec z = d * r;
  u[l] = z;
  if (l == 0u) u[ls] = (vec)(0.0f);
  barrier(CLK_LOCAL_MEM_FENCE);
  for (int q = 1; q < INNER; q++) {
    vec v = r - si * z;
    for (int o = o0; o < o1; o += 32) v -= val[o] * (u[min((uint)(col[o] - base), ls)] - z);
    z += d * v;
    barrier(CLK_LOCAL_MEM_FENCE);
    u[l] = z;
    barrier(CLK_LOCAL_MEM_FENCE);
  }
  if (on) y[i] = xi + z;
  const float4 w = group_sum(WIDEN(r * r), t);
  if (l == 0u) part[get_group_id(0)] = w;
}
kernel void v_end(global const int *perm, global const vec *x, global float *out, const uint n, const uint nc) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  const float4 v = WIDEN(x[i]);
  const uint j = (uint)perm[i];
  out[j] = v.x;
  if (nc > 1u) out[n + j] = v.y;
  if (nc > 2u) out[2u * n + j] = v.z;
}
kernel void v_total(global const float4 *part, global float4 *S, local float4 *t, const uint ng) {
  float4 v = (float4)(0.0f);
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) v += part[k];
  v = group_sum(v, t);
  if (get_local_id(0) == 0) S[0] = v;
}
#elif !defined(FLOW) /* ---------- multigrid and Krylov kernels ---------- */
/* (A v)_i for single and extended vectors */
static float row_f(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *v, int i) {
  const float vi = v[i];
  const int e = sp[(i >> 5) + 1];
  float t = s[i] * vi;
  for (int o = sp[i >> 5] + (i & 31); o < e; o += 32) t = MADD(val[o], v[col[o]] - vi, t);
  return t;
}
static float row_e(global const int *sp, global const int *col, global const float *val, global const float *s, global const ext *v, int i) {
  const ext vi = v[i];
  const int e = sp[(i >> 5) + 1];
  float t = s[i] * ext_float(vi);
  for (int o = sp[i >> 5] + (i & 31); o < e; o += 32) t = MADD(val[o], ext_diff(v[col[o]], vi), t);
  return t;
}

/* correction of one row from INNER sweeps over the block of this work-group: entries o0, o0 + 32 .. < o1, right-hand side r, row sum s, 1/diagonal d.
   Neighbours outside the block count as unchanged: they read the zero kept behind the block. Every work-item must call it, rows or not. */
static float block_solve(global const int *col, global const float *val, const int o0, const int o1, const int base, const float r, const float s,
                         const float d, local float *u, const float w) {
  const uint l = (uint)get_local_id(0), ls = (uint)get_local_size(0);
  float z = w * d * r;
  u[l] = z;
  if (l == 0u) u[ls] = 0.0f;
  barrier(CLK_LOCAL_MEM_FENCE);
  for (int q = 1; q < INNER; q++) {
    float t = MADD(-s, z, r);
    for (int o = o0; o < o1; o += 32) t = MADD(-val[o], u[min((uint)(col[o] - base), ls)] - z, t);
    z = MADD(w * d, t, z);
    barrier(CLK_LOCAL_MEM_FENCE);
    u[l] = z;
    barrier(CLK_LOCAL_MEM_FENCE);
  }
  return z;
}

/* ---------- start and end of a solve ---------- */
kernel void k_begin(global const int *perm, global const float *in, global float *b, global float *q, global ext *p, global ext *e, global float *S,
                    const uint n, const float scale) {
  const uint i = (uint)get_global_id(0);
  if (i >= n) return;
  b[i] = in[perm[i]] * scale;
  q[i] = 0.0f;
  p[i] = ext_of(0.0f);
  e[i] = ext_of(0.0f);
  if (i < 16u) S[i] = i == S_ONE ? 1.0f : 0.0f;
}
kernel void k_end(global const int *perm, global const ext *e, global ext *out, const uint n) {
  const uint i = (uint)get_global_id(0);
  if (i < n) out[perm[i]] = e[i];
}

/* ---------- one multigrid cycle: straight down, block sweeps on the way up ---------- */
kernel void k_down(global const int *cp, global float *b, const uint r0, const uint n) {
  const uint g = (uint)get_global_id(0);
  if (g >= n) return;
  const uint I = g + r0;
  float t = 0.0f;
  for (int i = cp[I]; i < cp[I + 1u]; i++) t += b[i];
  b[I] = t;
}
/* y = w times the coarse correction c, then one block sweep. inside, between: damping (see cycle() in sys.c) */
kernel void k_up(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *di,
                 global const int *agg, global const float *b, global const ext *c, global ext *y, global const float *S, local float *u,
                 const uint r0, const uint n, const uint iw, const float inside, const float between) {
  const int base = (int)(r0 + (uint)get_group_id(0) * (uint)get_local_size(0)), i = base + (int)get_local_id(0);
  const int on = get_global_id(0) < n;
  const float w = S[iw];
  ext yi = ext_of(0.0f);
  float r = 0.0f, si = 0.0f, d = 0.0f;
  int o0 = 0, o1 = 0;
  if (on) {
    const ext ci = c[agg[i]];
    yi = ext_mulf(ci, w);
    o0 = sp[i >> 5] + (i & 31);
    o1 = sp[(i >> 5) + 1];
    si = s[i];
    d = di[i];
    r = b[i] - si * ext_float(yi);
    for (int o = o0; o < o1; o += 32) r = MADD(-val[o] * w, ext_diff(c[agg[col[o]]], ci), r);
  }
  const float z = block_solve(col, val, o0, o1, base, r, si, d, u, inside);
  if (on) y[i] = ext_addf(yi, between * z);
}
/* one more block sweep, from v to y */
kernel void k_sweep(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *di,
                    global const float *b, global const ext *v, global ext *y, local float *u, const uint r0, const uint n,
                    const float inside, const float between) {
  const int base = (int)(r0 + (uint)get_group_id(0) * (uint)get_local_size(0)), i = base + (int)get_local_id(0);
  const int on = get_global_id(0) < n;
  float r = 0.0f, si = 0.0f, d = 0.0f;
  int o0 = 0, o1 = 0;
  if (on) {
    o0 = sp[i >> 5] + (i & 31);
    o1 = sp[(i >> 5) + 1];
    si = s[i];
    d = di[i];
    r = b[i] - row_e(sp, col, val, s, v, i);
  }
  const float z = block_solve(col, val, o0, o1, base, r, si, d, u, inside);
  if (on) y[i] = ext_addf(v[i], between * z);
}
/* the same on the finest level, with the sums (b,y) and (q,y) for conjugate gradients */
kernel void k_sweep0(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *di,
                     global const float *b, global const ext *v, global ext *y, global const float *q, global float4 *part, local float *u,
                     local float4 *t, const uint n) {
  const int base = (int)((uint)get_group_id(0) * (uint)get_local_size(0)), i = base + (int)get_local_id(0);
  const int on = get_global_id(0) < n;
  float r = 0.0f, si = 0.0f, d = 0.0f;
  int o0 = 0, o1 = 0;
  if (on) {
    o0 = sp[i >> 5] + (i & 31);
    o1 = sp[(i >> 5) + 1];
    si = s[i];
    d = di[i];
    r = b[i] - row_e(sp, col, val, s, v, i);
  }
  const float z = block_solve(col, val, o0, o1, base, r, si, d, u, INSIDE);
  float4 w = (float4)(0.0f);
  if (on) {
    const ext yi = ext_addf(v[i], BETWEEN * z);
    y[i] = yi;
    w.x = b[i] * ext_float(yi);
    w.y = q[i] * ext_float(yi);
  }
  w = group_sum(w, t);
  if (get_local_id(0) == 0) part[get_group_id(0)] = w;
}

/* ---------- products with their sums ---------- */
/* mode 0: q = A v and (v,q), the step of conjugate gradients
   mode 1: q = A v and ((t,b), (t,q)) with t = v, or t = q when the matrix is not symmetric
   mode 2: u = A v, not stored, and ((t,q), (t,u), (t,b)) with t = v or u */
kernel void k_mul(global const int *sp, global const int *col, global const float *val, global const float *s, global const ext *v, global float *q,
                  global const float *b, global float4 *part, local float4 *t, const uint r0, const uint n, const uint K, const uint mode,
                  const uint sym) {
  const uint ls = (uint)get_local_size(0), g = (uint)get_group_id(0), i0 = g * ls * K + (uint)get_local_id(0);
  float4 w = (float4)(0.0f);
  for (uint k = 0u; k < K; k++) {
    const uint j = i0 + k * ls;
    if (j < n) {
      const int i = (int)(j + r0);
      const float u = row_e(sp, col, val, s, v, i), z = sym ? ext_float(v[i]) : u;
      if (mode == 2u) {
        w.x += z * q[i];
        w.y += z * u;
        w.z += z * b[i];
      } else {
        q[i] = u;
        w.x += mode == 0u ? z * u : z * b[i];
        w.y += z * u;
      }
    }
  }
  w = group_sum(w, t);
  if (get_local_id(0) == 0) part[g] = w;
}

/* ---------- vector updates ---------- */
kernel void k_dir(global const ext *z, global ext *p, global const float *S, const uint n) {
  const uint i = (uint)get_global_id(0);
  if (i < n) p[i] = ext_add(z[i], ext_mulf(p[i], S[S_BETA]));
}
kernel void k_step(global const ext *p, global const float *q, global ext *e, global float *b, global const float *S, global float4 *part,
                   local float4 *t, const uint n, const uint K, const uint at) {
  const uint ls = (uint)get_local_size(0), g = (uint)get_group_id(0), i0 = g * ls * K + (uint)get_local_id(0);
  const float al = S[S_ALPHA];
  float4 v = (float4)(0.0f);
  for (uint k = 0u; k < K; k++) {
    const uint i = i0 + k * ls;
    if (i < n) {
      const float r = MADD(-al, q[at * n + i], b[i]);
      e[i] = ext_add(e[i], ext_mulf(p[at * n + i], al));
      b[i] = r;
      v.x += r * r;
    }
  }
  v = group_sum(v, t);
  if (get_local_id(0) == 0) part[g] = v;
}
/* K-cycle: right-hand side left after the first step, and the combination of both corrections */
kernel void k_left(global const float *q, global float *b, global const float *S, const uint r0, const uint n, const uint is) {
  const uint g = (uint)get_global_id(0);
  if (g < n) b[g + r0] = MADD(-S[is], q[g + r0], b[g + r0]);
}
kernel void k_both(global ext *y, global const ext *y2, global const float *S, const uint r0, const uint n, const uint is) {
  const uint g = (uint)get_global_id(0);
  if (g >= n) return;
  const uint i = g + r0;
  y[i] = ext_add(ext_mulf(y[i], S[is + 2u]), ext_mulf(y2[i], S[is + 3u]));
}

/* ---------- conjugate residuals for matrices that are not symmetric; up to 12 directions Z and their products Q are kept ---------- */
/* direction k: q = A y, both stored, and the sums of q with the m products kept and with the residual */
kernel void k_gmul(global const int *sp, global const int *col, global const float *val, global const float *s, global const ext *y, global ext *Z,
                   global float *Q, global float4 *part, local float4 *t, const uint n, const uint K, const uint at, const uint m) {
  const uint ls = (uint)get_local_size(0), g = (uint)get_group_id(0), i0 = g * ls * K + (uint)get_local_id(0);
  float w[12];
  for (uint j = 0u; j < 12u; j++) w[j] = 0.0f;
  for (uint k = 0u; k < K; k++) {
    const uint i = i0 + k * ls;
    if (i < n) {
      const float u = row_e(sp, col, val, s, y, (int)i);
      Q[at * n + i] = u;
      Z[at * n + i] = y[i];
      for (uint j = 0u; j < m; j++) w[j] += j == at ? 0.0f : u * Q[j * n + i];
    }
  }
  float4 a = group_sum((float4)(w[0], w[1], w[2], w[3]), t);
  if (get_local_id(0) == 0) part[3u * g] = a;
  a = group_sum((float4)(w[4], w[5], w[6], w[7]), t);
  if (get_local_id(0) == 0) part[3u * g + 1u] = a;
  a = group_sum((float4)(w[8], w[9], w[10], w[11]), t);
  if (get_local_id(0) == 0) part[3u * g + 2u] = a;
}
kernel void k_gfactor(global const float4 *part, global float *S, local float4 *t, const uint ng, const uint at, const uint m) {
  for (uint j = 0u; j < 3u; j++) {
    float4 v = (float4)(0.0f);
    for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) v += part[3u * k + j];
    v = group_sum(v, t);
    if (get_local_id(0) == 0) {
      const float a[4] = {v.x, v.y, v.z, v.w};
      for (uint i = 0u; i < 4u; i++) {
        const uint d = 4u * j + i;
        const float nn = S[S_GCR + 12u + d];
        S[S_GCR + d] = d < m && d != at && nn > 0.0f ? a[i] / nn : 0.0f;
      }
    }
  }
}
kernel void k_gorth(global ext *Z, global float *Q, global const float *b, global const float *S, global float4 *part, local float4 *t,
                    const uint n, const uint K, const uint at, const uint m) {
  const uint ls = (uint)get_local_size(0), g = (uint)get_group_id(0), i0 = g * ls * K + (uint)get_local_id(0);
  float4 v = (float4)(0.0f);
  for (uint k = 0u; k < K; k++) {
    const uint i = i0 + k * ls;
    if (i < n) {
      float q = Q[at * n + i];
      ext z = Z[at * n + i];
      for (uint j = 0u; j < m; j++) {
        const float f = S[S_GCR + j];
        if (j != at) {
          q = MADD(-f, Q[j * n + i], q);
          z = ext_add(z, ext_mulf(Z[j * n + i], -f));
        }
      }
      Q[at * n + i] = q;
      Z[at * n + i] = z;
      v.x += q * b[i];
      v.y += q * q;
    }
  }
  v = group_sum(v, t);
  if (get_local_id(0) == 0) part[g] = v;
}

/* ---------- second half of every sum, and the scalars that follow from it ---------- */
kernel void k_scalar(global const float4 *part, global float *S, local float4 *t, const uint ng, const uint op, const uint is) {
  float4 v = (float4)(0.0f);
  for (uint k = (uint)get_local_id(0); k < ng; k += (uint)get_local_size(0)) v += part[k];
  v = group_sum(v, t);
  if (get_local_id(0) != 0) return;
  if (op == 0u) { /* (r,z), (q,z): direction. q is A p of the step before */
    const float pq = S[S_PQ];
    S[S_BETA] = pq > 0.0f ? -v.y / pq : 0.0f;
    S[S_RZ] = v.x;
  } else if (op == 1u) { /* (p,q): step length */
    S[S_PQ] = v.x;
    S[S_ALPHA] = v.x > 0.0f ? S[S_RZ] / v.x : 0.0f;
    if (!(v.x > 0.0f)) S[S_BAD] = 1.0f;
  } else if (op == 2u) S[S_RR] = v.x;
  else if (op == 3u) { /* weight of a coarse correction, or first step of a K-cycle */
    S[is] = v.y > 0.0f && v.x > 0.0f ? fmin(v.x / v.y, 3.0f) : 0.0f;
    S[is + 1u] = v.y;
  } else if (op == 4u) { /* second step of a K-cycle */
    const float d = S[is + 1u], g = d > 0.0f ? v.x / d : 0.0f, h = v.y - g * v.x, a = h > 1e-6f * v.y ? v.z / h : 0.0f;
    S[is + 2u] = S[is] - a * g;
    S[is + 3u] = a;
  } else { /* conjugate residuals: step along direction is */
    S[S_GCR + 12u + is] = v.y;
    S[S_ALPHA] = v.y > 0.0f ? v.x / v.y : 0.0f;
    if (!(v.y > 0.0f)) S[S_BAD] = 1.0f;
  }
}

/* ---------- the small levels, all in one work-group ---------- */
/* SWEEPS damped Jacobi sweeps from x, ends in x; q is scratch */
static void tail_sweeps(global const int *sp, global const int *col, global const float *val, global const float *s, global const float *di,
                        global const float *b, global float *x, global float *q, const int a, const int e, const int sweeps, const float w) {
  const int l = (int)get_local_id(0), n = (int)get_local_size(0);
  for (int k = 0; k < sweeps; k++) {
    for (int i = a + l; i < e; i += n) q[i] = MADD(w * di[i], b[i] - row_f(sp, col, val, s, x, i), x[i]);
    barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
    for (int i = a + l; i < e; i += n) x[i] = MADD(w * di[i], b[i] - row_f(sp, col, val, s, q, i), q[i]);
    barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
  }
}
kernel void k_tail(global const int *lv, global const int *sp, global const int *col, global const float *val, global const float *s,
                   global const float *di, global const int *agg, global const int *cp, global float *b, global float *x, global float *q,
                   global ext *y, local float4 *t, const uint first, const uint count, const uint closed, const uint sym) {
  const int l = (int)get_local_id(0), n = (int)get_local_size(0);
  const int last = (int)(first + count) - 1;
  for (int v = (int)first; v < last; v++) {
    for (int I = lv[2 * v + 2] + l, e = lv[2 * v + 2] + lv[2 * v + 3]; I < e; I += n) {
      float r = 0.0f;
      for (int i = cp[I]; i < cp[I + 1]; i++) r += b[i];
      b[I] = r;
    }
    barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
  }
  { /* last level: Chebyshev steps, written as weighted sweeps in an order that keeps rounding small. They suit real spectra only: flow that turns
       in circles has complex ones, which such steps would blow up, so matrices that are not symmetric get plain damped sweeps, and more of them */
    const int a = lv[2 * last], e = a + lv[2 * last + 1];
    /* a closed region leaves this level singular: what cannot be balanced must not grow (no barrier inside a condition: some compilers trip over it) */
    float4 v = (float4)(0.0f);
    for (int i = a + l; i < e; i += n) v.x += b[i];
    v = group_sum(v, t);
    if (l == 0) t[0] = v;
    barrier(CLK_LOCAL_MEM_FENCE);
    const float m = closed ? t[0].x / (float)(e - a) : 0.0f;
    for (int i = a + l; i < e; i += n) {
      b[i] -= m;
      x[i] = 0.0f;
    }
    barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
    for (int k = 0; k < (sym ? TAIL_STEPS : 3 * TAIL_STEPS); k++) {
      const float w = sym ? tail_weight[k % TAIL_STEPS] : INSIDE;
      for (int i = a + l; i < e; i += n) q[i] = b[i] - row_f(sp, col, val, s, x, i);
      barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
      for (int i = a + l; i < e; i += n) x[i] = MADD(w * di[i], q[i], x[i]);
      barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
    }
  }
  for (int v = last - 1; v >= (int)first; v--) {
    const int a = lv[2 * v], e = a + lv[2 * v + 1], a2 = lv[2 * v + 2], e2 = a2 + lv[2 * v + 3];
    float4 u = (float4)(0.0f);
    for (int I = a2 + l; I < e2; I += n) {
      const float p = row_f(sp, col, val, s, x, I), z = sym ? x[I] : p;
      u.x += z * b[I];
      u.y += z * p;
    }
    u = group_sum(u, t);
    if (l == 0) t[0] = u;
    barrier(CLK_LOCAL_MEM_FENCE);
    u = t[0];
    const float w = u.x > 0.0f && u.y > 0.0f ? fmin(u.x / u.y, 3.0f) : 0.0f;
    for (int i = a + l; i < e; i += n) x[i] = w * x[agg[i]];
    barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE);
    tail_sweeps(sp, col, val, s, di, b, x, q, a, e, 2, INSIDE);
  }
  for (int i = lv[2 * first] + l, e = lv[2 * first] + lv[2 * first + 1]; i < e; i += n) y[i] = ext_of(x[i]);
}
#endif
