/* Cribwork native engine: thread pool.
   par(n, f) runs f(i) for i = 0 .. n-1 on every core and returns when all are done. Calls may nest, and several threads may call
   at once: idle workers look through the open jobs and take the next index of whichever still has some. Workers spin for a short
   while before they sleep, because a solver opens thousands of short jobs in a row. */
#pragma once
#include <atomic>
#include <cstdint>
#include <type_traits>
#if defined(_MSC_VER)
#include <intrin.h>
#endif
namespace cw {
typedef int64_t i64;

inline void relax() {
#if defined(_MSC_VER) && (defined(_M_X64) || defined(_M_IX86))
  _mm_pause();
#elif defined(_MSC_VER)
  __yield();
#elif defined(__x86_64__)
  __builtin_ia32_pause();
#elif defined(__aarch64__)
  __asm__ __volatile__("yield");
#endif
}

int threads();             /* how many run at once, the caller included */
void setThreads(int n);    /* 0 = as many as the machine has cores */
int physicalCores();
int logicalCores();
void run(i64 n, void (*fn)(void *, i64), void *ctx);
bool help();               /* do one piece of any open job; false when there is none */
void nap();                /* give the core away for a moment */

template <class F> void par(i64 n, F &&f) {
  if (n <= 0) return;
  if (n == 1 || threads() < 2) { for (i64 i = 0; i < n; i++) f(i); return; }
  typedef typename std::remove_reference<F>::type Fn;
  run(n, [](void *c, i64 i) { (*static_cast<Fn *>(c))(i); }, const_cast<void *>(static_cast<const void *>(&f)));
}
/* f(begin, end) over pieces of `grain`. The cut never depends on the number of threads, so sums over pieces are repeatable. */
template <class F> void chunks(i64 n, i64 grain, F &&f) {
  const i64 m = (n + grain - 1) / grain;
  par(m, [&](i64 c) { const i64 a = c * grain, b = a + grain < n ? a + grain : n; f(a, b); });
}
/* f(part, begin, end): one piece per thread */
template <class F> void shares(i64 n, i64 least, F &&f) {
  i64 m = threads();
  if (m > n / least) m = n / least;
  if (m < 1) m = 1;
  par(m, [&](i64 c) { f(c, n * c / m, n * (c + 1) / m); });
}
}  // namespace cw
