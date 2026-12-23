/* the instruction set every computer of this kind has (SSE2, NEON, or plain C++), and the choice between the tables */
#define KTABLE kernBase
#if defined(__aarch64__) || defined(_M_ARM64)
#define KNAME "neon"
#define KRATE 2.2e10
#elif defined(__SSE2__) || defined(_M_X64)
#define KNAME "sse2"
#define KRATE 0.8e10
#else
#define KNAME "plain"
#define KRATE 0.4e10
#endif
#include "kern_impl.h"
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
#define X64 1
#if defined(_MSC_VER)
#include <intrin.h>
#else
#include <cpuid.h>
#endif
#endif
namespace cw {
namespace {
int level() { /* 0 base, 1 AVX2 + FMA, 2 AVX-512 F + DQ + VL */
#if defined(X64)
  unsigned r[4] = {0, 0, 0, 0}, x = 0;
#if defined(_MSC_VER)
  int c[4]; __cpuid(c, 0); if (c[0] < 7) return 0;
  __cpuid(c, 1); r[2] = (unsigned)c[2];
  if (!(r[2] >> 27 & 1)) return 0;
  x = (unsigned)_xgetbv(0); __cpuidex(c, 7, 0); r[1] = (unsigned)c[1];
#else
  unsigned a, b, c, d; if (__get_cpuid_max(0, nullptr) < 7) return 0;
  __cpuid(1, a, b, c, d); r[2] = c;
  if (!(c >> 27 & 1)) return 0;
  unsigned hi; __asm__ __volatile__(".byte 0x0f, 0x01, 0xd0" : "=a"(x), "=d"(hi) : "c"(0));
  __cpuid_count(7, 0, a, b, c, d); r[1] = b;
#endif
  const bool fma = r[2] >> 12 & 1, avx2 = r[1] >> 5 & 1, os = (x & 6) == 6, z = (r[1] >> 16 & 1) && (r[1] >> 17 & 1) && (r[1] >> 31 & 1) && (x & 0xe6) == 0xe6;
  if (!fma || !avx2 || !os) return 0;
  return z ? 2 : 1;
#else
  return 0;
#endif
}
const Kern *pick(int l) {
#if defined(X64)
  if (l == 2) return &kernAvx512;
  if (l == 1) return &kernAvx2;
#endif
  (void)l; return &kernBase;
}
const Kern *now = nullptr;
}  // namespace
const Kern &kern() { if (!now) now = pick(level()); return *now; }
bool hasAvx2() { return level() > 0 && &kern() != &kernBase; }
int useKern(const char *n) {
  const int top = level(); int l = top;
  if (n && n[0]) { l = n[0] == 'a' ? (n[3] == '5' ? 2 : 1) : 0; if (l > top) l = top; }
  now = pick(l); return l;
}
}  // namespace cw
