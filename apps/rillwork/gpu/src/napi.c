#include "napi.h"
#ifdef _WIN32
#include <windows.h>
static void *host_sym(const char *n) {
  static HMODULE m[3];
  if (!m[0]) {
    m[0] = GetModuleHandleA(NULL);
    m[1] = GetModuleHandleA("node.dll");
    m[2] = GetModuleHandleA("libnode.dll");
  }
  for (int i = 0; i < 3; i++) {
    void *p = m[i] ? (void *)(uintptr_t)GetProcAddress(m[i], n) : NULL;
    if (p) return p;
  }
  return NULL;
}
#else
#include <dlfcn.h>
static void *host_sym(const char *n) { return dlsym(RTLD_DEFAULT, n); }
#endif
#define NAPI_DEF(N, A) N##_fn N;
NAPI_FUNCS(NAPI_DEF)
int napi_load(void) {
#define NAPI_GET(N, A) \
  if (!(N = (N##_fn)(uintptr_t)host_sym(#N))) return -1;
  NAPI_FUNCS(NAPI_GET)
  return 0;
}
