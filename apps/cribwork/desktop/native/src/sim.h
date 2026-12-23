/* Cribwork native engine: what src/explicit.c and src/quick.c need around them when they are compiled as C++.
   Each file becomes the body of a struct: its functions are members and its globals are fields, so every model has its own state and the
   original source stays the only copy of the physics. Memory is the buffer of a WebAssembly.Memory, exactly as in the browser, so the
   JS side is the same too; addresses that cross to JS are offsets into it. */
#pragma once
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <new>
#include "pool.h"
#if defined(_MSC_VER)
#define CW_INL __forceinline
#else
#define CW_INL inline __attribute__((always_inline))
#endif
namespace cw {
namespace {
struct Oom {};
struct Any { void *p; template <class T> operator T *() const { return static_cast<T *>(p); } };
struct Sim {
  unsigned char *base = nullptr; uint64_t have = 0, heap = 1024;
  bool (*grow)(void *who, uint64_t bytes) = nullptr; void *who = nullptr; /* asks JS for more; the start of the buffer must not move */
  template <class T> CW_INL T *at(unsigned i) const { return i ? reinterpret_cast<T *>(base + i) : nullptr; }
  unsigned handle(const void *p) const { return p ? (unsigned)(static_cast<const unsigned char *>(p) - base) : 0; }
  void *take(uint64_t bytes, uint64_t limit) {
    const uint64_t at = heap, end = at + ((bytes + 63) & ~uint64_t(63));
    if (end > limit || (end > have && !grow(who, end))) throw Oom();
    heap = end; return base + at;
  }
};
/* a bare growing array: no library templates, because these files are also compiled with AVX2 on and the linker may keep either copy */
template <class T> struct Arr {
  T *p = nullptr; int64_t n = 0, cap = 0;
  Arr() {} Arr(const Arr &) = delete; Arr &operator=(const Arr &) = delete; ~Arr() { std::free(p); }
  void size(int64_t m) { if (m > cap) { cap = m + m / 2 + 16; T *q = static_cast<T *>(std::realloc(static_cast<void *>(p), (size_t)cap * sizeof(T))); if (!q) throw Oom(); p = q; } n = m; }
  void add(const T &v) { size(n + 1); p[n - 1] = v; }
  T &operator[](int64_t i) const { return p[i]; }
};
}  // namespace
}  // namespace cw
