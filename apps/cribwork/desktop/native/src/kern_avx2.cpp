/* compiled with AVX2 and FMA switched on */
#if (defined(__x86_64__) || defined(_M_X64)) && !defined(CW_PLAIN)
#define K_AVX2 1
#define KTABLE kernAvx2
#define KNAME "avx2"
#define KRATE 2.8e10
#include "kern_impl.h"
#endif
