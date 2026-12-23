#include "gpu.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "flow.inc"
#include "gas.inc"
#include "kernels.inc"
Dev *mr_dev;
int mr_devs;
char mr_error[512];
static DevOptions opt;
const char *cl_name(int c) {
  static char t[48];
  switch (c) {
    case 0: return "no error";
    case CL_DEVICE_NOT_AVAILABLE: return "device not available";
    case CL_MEM_OBJECT_ALLOCATION_FAILURE: return "not enough graphics memory";
    case CL_OUT_OF_RESOURCES: return "device out of resources or lost";
    case CL_OUT_OF_HOST_MEMORY: return "not enough memory";
    case CL_BUILD_PROGRAM_FAILURE: return "kernels did not compile";
    case MR_MEMORY: return "not enough memory";
    case MR_NAN: return "result was not finite";
    case MR_STUCK: return "residual did not fall";
    case MR_WRONG: return "wrong answer";
  }
  snprintf(t, sizeof t, "OpenCL error %d", c);
  return t;
}
static void text(cl_device_id d, cl_uint what, char *out, size_t len) {
  size_t n = 0;
  char buf[1024];
  out[0] = 0;
  if (clGetDeviceInfo(d, what, sizeof buf - 1, buf, &n) || !n) return;
  buf[n < sizeof buf ? n : sizeof buf - 1] = 0;
  char *s = buf;
  while (*s == ' ') s++;
  for (size_t k = strlen(s); k && s[k - 1] == ' ';) s[--k] = 0;
  snprintf(out, len, "%s", s);
}
static int has_ext(cl_device_id d, const char *name) {
  size_t n = 0;
  int yes = 0;
  if (clGetDeviceInfo(d, CL_DEVICE_EXTENSIONS, 0, NULL, &n) || !n) return 0;
  char *s = malloc(n + 1);
  if (s && !clGetDeviceInfo(d, CL_DEVICE_EXTENSIONS, n, s, NULL)) {
    s[n] = 0;
    const size_t k = strlen(name);
    for (const char *p = s; (p = strstr(p, name)); p += k)
      if ((p == s || p[-1] == ' ') && (p[k] == 0 || p[k] == ' ')) yes = 1;
  }
  free(s);
  return yes;
}
static int add(cl_device_id id, int layered) {
  cl_bitfield type = 0;
  cl_bool ok = 1, comp = 1, uni = 0;
  Dev d;
  memset(&d, 0, sizeof d);
  d.id = id;
  clGetDeviceInfo(id, CL_DEVICE_TYPE, sizeof type, &type, NULL);
  d.gpu = (type & CL_DEVICE_TYPE_GPU) != 0;
  if (!d.gpu && !opt.cpu) return 0;
  clGetDeviceInfo(id, CL_DEVICE_AVAILABLE, sizeof ok, &ok, NULL);
  clGetDeviceInfo(id, CL_DEVICE_COMPILER_AVAILABLE, sizeof comp, &comp, NULL);
  if (!ok || !comp) return 0;
  text(id, CL_DEVICE_NAME, d.name, sizeof d.name);
  text(id, CL_DEVICE_VENDOR, d.vendor, sizeof d.vendor);
  text(id, CL_DRIVER_VERSION, d.driver, sizeof d.driver);
  if (strstr(d.vendor, "Advanced Micro")) { /* AMD reports a code name (gfx1101) here and the product name elsewhere */
    char board[128];
    text(id, CL_DEVICE_BOARD_NAME_AMD, board, sizeof board);
    if (board[0]) snprintf(d.name, sizeof d.name, "%s", board);
  }
  if (layered || strstr(d.name, "Microsoft Basic")) return 0;
  clGetDeviceInfo(id, CL_DEVICE_GLOBAL_MEM_SIZE, sizeof d.memory, &d.memory, NULL);
  clGetDeviceInfo(id, CL_DEVICE_MAX_MEM_ALLOC_SIZE, sizeof d.max_alloc, &d.max_alloc, NULL);
  clGetDeviceInfo(id, CL_DEVICE_LOCAL_MEM_SIZE, sizeof d.local_mem, &d.local_mem, NULL);
  clGetDeviceInfo(id, CL_DEVICE_MAX_COMPUTE_UNITS, sizeof d.units, &d.units, NULL);
  clGetDeviceInfo(id, CL_DEVICE_MAX_WORK_GROUP_SIZE, sizeof d.max_wg, &d.max_wg, NULL);
  clGetDeviceInfo(id, CL_DEVICE_HOST_UNIFIED_MEMORY, sizeof uni, &uni, NULL);
  d.unified = uni != 0 && !opt.apart;
  size_t items[8] = {0};
  if (!clGetDeviceInfo(id, CL_DEVICE_MAX_WORK_ITEM_SIZES, sizeof items, items, NULL) && items[0] && items[0] < d.max_wg) d.max_wg = items[0];
  if (d.max_wg < 1) d.max_wg = 1;
  if (d.memory < (64u << 20) || !d.local_mem) return 0;
  if (d.max_alloc < d.memory / 16) d.max_alloc = d.memory / 4; /* some drivers report nothing useful */
  cl_bitfield fp = 0;
  clGetDeviceInfo(id, CL_DEVICE_DOUBLE_FP_CONFIG, sizeof fp, &fp, NULL);
  d.fp64 = fp != 0 && has_ext(id, "cl_khr_fp64") && !opt.nofp64;
  int same = 0; /* the same card can be offered by two drivers, and two cards can have the same name */
  unsigned char u[16] = {0}, v[16];
  const int hu = has_ext(id, "cl_khr_device_uuid") && !clGetDeviceInfo(id, CL_DEVICE_UUID_KHR, 16, u, NULL);
  for (int i = 0; i < mr_devs; i++) {
    if (hu && !opt.split && has_ext(mr_dev[i].id, "cl_khr_device_uuid") && !clGetDeviceInfo(mr_dev[i].id, CL_DEVICE_UUID_KHR, 16, v, NULL) && !memcmp(u, v, 16)) return 0;
    if (!strcmp(mr_dev[i].name, d.name)) same++;
  }
  if (same) snprintf(d.key, sizeof d.key, "%s #%d", d.name, same + 1);
  else snprintf(d.key, sizeof d.key, "%s", d.name);
  Dev *t = realloc(mr_dev, (size_t)(mr_devs + 1) * sizeof *t);
  if (!t) return -1;
  mr_dev = t;
  mr_dev[mr_devs++] = d;
  return 0;
}
int dev_list(const DevOptions *o) {
  if (mr_dev) return mr_devs;
  opt = *o;
  if (ocl_load(o->lib, mr_error, sizeof mr_error)) return -1;
  cl_platform_id pl[16];
  cl_uint np = 0;
  const int e = clGetPlatformIDs(16, pl, &np);
  if (e || !np) {
    snprintf(mr_error, sizeof mr_error, "no OpenCL driver is installed");
    return -1;
  }
  if (np > 16) np = 16;
  for (int round = 0; round < 2; round++) /* Microsoft's OpenCL-on-Direct3D layer lists the same cards again: only when there is nothing else */
    for (cl_uint i = 0; i < np; i++) {
      char nm[128] = "";
      clGetPlatformInfo(pl[i], CL_PLATFORM_NAME, sizeof nm - 1, nm, NULL);
      if ((strstr(nm, "OpenCLOn12") != NULL) != round || (round && mr_devs)) continue;
      cl_device_id dv[16];
      cl_uint nd = 0;
      if (clGetDeviceIDs(pl[i], o->cpu ? CL_DEVICE_TYPE_ALL : CL_DEVICE_TYPE_GPU, 16, dv, &nd)) continue;
      if (nd > 16) nd = 16;
      for (cl_uint k = 0; k < nd; k++) {
        cl_device_id part[8];
        cl_uint got = 0, cu = 0;
        if (o->split > 1) {
          clGetDeviceInfo(dv[k], CL_DEVICE_MAX_COMPUTE_UNITS, sizeof cu, &cu, NULL);
          intptr_t pr[12] = {CL_DEVICE_PARTITION_BY_COUNTS};
          int s = 0;
          for (; s < o->split && s < 8; s++) pr[1 + s] = cu / (cl_uint)o->split ? cu / (cl_uint)o->split : 1;
          pr[1 + s] = CL_DEVICE_PARTITION_BY_COUNTS_LIST_END;
          pr[2 + s] = 0;
          if (clCreateSubDevices(dv[k], pr, 8, part, &got)) got = 0;
        }
        for (cl_uint s = 0; s < got; s++) add(part[s], 0);
        if (!got) add(dv[k], 0);
      }
    }
  if (!mr_devs) snprintf(mr_error, sizeof mr_error, "no graphics card with an OpenCL driver was found");
  return mr_devs;
}
static cl_program build(Dev *d, const char *more) {
  /* weights of the Chebyshev sweeps on the last level: spectrum 2/60 .. 2, large and small steps mixed so that nothing grows on the way */
  static const int order[16] = {0, 15, 7, 8, 3, 12, 4, 11, 1, 14, 6, 9, 2, 13, 5, 10};
  char head[640], o[200];
  int e = 0, m = snprintf(head, sizeof head, "#define TAIL_STEPS 16\nconstant float tail_weight[16] = {");
  for (int k = 0; k < 16; k++) {
    const double hi = 2.0, lo = hi / 60, w = 1 / ((hi + lo) / 2 - (hi - lo) / 2 * cos(3.14159265358979 * (2 * order[k] + 1) / 32));
    m += snprintf(head + m, sizeof head - (size_t)m, "%s%.7ff", k ? ", " : "", w);
  }
  snprintf(head + m, sizeof head - (size_t)m, "};\n");
  const char *src[4] = {head, (const char *)kernels_cl, (const char *)flow_cl, (const char *)gas_cl};
  const size_t len[4] = {strlen(head), sizeof kernels_cl, sizeof flow_cl, sizeof gas_cl};
  const cl_uint parts = strstr(more, "GAS") ? 4 : strstr(more, "FLOW") ? 3 : 2;
  cl_program p = NULL;
  for (int round = 0; round < 2; round++) { /* an old driver may not know the version switch */
    p = clCreateProgramWithSource(d->ctx, parts, src, len, &e);
    if (e || !p) break;
    snprintf(o, sizeof o, "%s%s%s%s", round ? "" : "-cl-std=CL1.2", d->fp64 ? " -DFP64" : "", more, opt.strict ? " -Werror" : "");
    e = clBuildProgram(p, 1, &d->id, o, NULL, NULL);
    if (!e) return p;
    if (!round && !opt.strict) {
      clReleaseProgram(p);
      p = NULL;
    } else break;
  }
  size_t n = 0;
  snprintf(d->error, sizeof d->error, "%s", cl_name(e));
  if (p && !clGetProgramBuildInfo(p, d->id, CL_PROGRAM_BUILD_LOG, 0, NULL, &n) && n > 2) {
    char *log = malloc(n + 1);
    if (log && !clGetProgramBuildInfo(p, d->id, CL_PROGRAM_BUILD_LOG, n, log, NULL)) {
      log[n] = 0;
      snprintf(d->error, sizeof d->error, "%s: %.300s", cl_name(e), log);
    }
    free(log);
  }
  if (p) clReleaseProgram(p);
  return NULL;
}
int dev_open(Dev *d) {
  if (d->state) return d->state > 0 ? 0 : -1;
  int e = 0;
  d->state = -1;
  d->ctx = clCreateContext(NULL, 1, &d->id, NULL, NULL, &e);
  if (e || !d->ctx) {
    snprintf(d->error, sizeof d->error, "could not be opened (%s)", cl_name(e));
    return -1;
  }
  d->q = clCreateCommandQueue(d->ctx, d->id, 0, &e);
  if (e || !d->q) {
    snprintf(d->error, sizeof d->error, "gave no command queue (%s)", cl_name(e));
    return -1;
  }
  if (!(d->prog = build(d, ""))) return -1;
  d->state = 1;
  return 0;
}
int dev_vec(Dev *d, int which) {
  static const char *const more[3] = {" -DNV=1", " -DNV=2", " -DNV=4"};
  if (!d->vec[which]) d->vec[which] = build(d, more[which]);
  return d->vec[which] ? 0 : -1;
}
cl_program dev_flow(Dev *d, int gas) {
  cl_program *p = gas ? &d->gas : &d->flow;
  if (!*p) *p = build(d, gas ? " -DFLOW -DGAS" : " -DFLOW");
  return *p;
}
