#include "ocl.h"
#include <stdio.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
static void *lib_open(const char *p) { return (void *)LoadLibraryExA(p, NULL, strpbrk(p, "\\/") ? LOAD_WITH_ALTERED_SEARCH_PATH : LOAD_LIBRARY_SEARCH_SYSTEM32); }
static void *lib_sym(void *h, const char *n) { return (void *)(uintptr_t)GetProcAddress((HMODULE)h, n); }
#else
#include <dlfcn.h>
static void *lib_open(const char *p) { return dlopen(p, RTLD_NOW | RTLD_LOCAL); }
static void *lib_sym(void *h, const char *n) { return dlsym(h, n); }
#endif
#define OCL_DEF(R, N, A) N##_fn N;
OCL_FUNCS(OCL_DEF)
static int loaded;
int ocl_load(const char *path, char *err, size_t len) {
  static const char *const names[] = {
#if defined(_WIN32)
      "OpenCL.dll",
#elif defined(__APPLE__)
      "/System/Library/Frameworks/OpenCL.framework/OpenCL", "/System/Library/Frameworks/OpenCL.framework/Versions/A/OpenCL",
#else
      "libOpenCL.so.1", "libOpenCL.so",
#endif
      NULL};
  if (loaded) return 0;
  void *h = NULL;
  if (path && *path) h = lib_open(path);
  else
    for (int i = 0; names[i] && !h; i++) h = lib_open(names[i]);
  if (!h) {
    snprintf(err, len, "no OpenCL library on this computer (it comes with the graphics driver)");
    return -1;
  }
#define OCL_GET(R, N, A) \
  if (!(N = (N##_fn)(uintptr_t)lib_sym(h, #N))) { \
    snprintf(err, len, "the OpenCL library has no %s", #N); \
    return -2; \
  }
  OCL_FUNCS(OCL_GET)
  loaded = 1;
  return 0;
}
